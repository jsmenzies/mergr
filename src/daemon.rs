use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::oneshot;
use tokio::task::JoinSet;
use tokio::time::{Instant, MissedTickBehavior};

use crate::adapters::herdr::HerdrClient;
use crate::adapters::herdr_events::HerdrEventStream;
use crate::app::{Action, App};
use crate::error::{Error, Result};
use crate::ipc::{self, BindOutcome, CommandResult};

const COMMAND_QUEUE_CAPACITY: usize = 64;
const HOUSEKEEPING_INTERVAL: Duration = Duration::from_secs(30);
const TIMER_RESOLUTION: Duration = Duration::from_secs(1);

struct QueuedWork {
    action: Action,
    workspace_id: Option<String>,
    responses: Vec<oneshot::Sender<CommandResult>>,
}

struct ActiveWork {
    action: Action,
}

type WorkCompletion = (Action, Vec<oneshot::Sender<CommandResult>>, CommandResult);

pub async fn run() -> Result<()> {
    let (listener, _socket_guard) = match ipc::bind().await? {
        BindOutcome::Ready { listener, guard } => (listener, guard),
        BindOutcome::AlreadyRunning => return Ok(()),
    };
    let app = Arc::new(App::from_environment()?);
    let herdr = HerdrClient::from_environment()?;
    let mut timer_interval_seconds = match app.refresh_interval_seconds() {
        Ok(seconds) => seconds,
        Err(error) => {
            eprintln!("mergr: could not load timer configuration: {error}");
            0
        }
    };
    let mut events = HerdrEventStream::connect(herdr.socket_path()).await?;
    let (command_tx, mut command_rx) = tokio::sync::mpsc::channel(COMMAND_QUEUE_CAPACITY);
    let ipc_task = tokio::spawn(ipc::serve(listener, command_tx));

    let mut queue = VecDeque::new();
    enqueue(&mut queue, None, Action::RefreshAll, None, None);
    let mut workers = JoinSet::new();
    let mut active_work = start_next(&mut queue, &mut workers, &app);

    let mut next_periodic_refresh = periodic_deadline(timer_interval_seconds, Instant::now());
    let mut timer_tick = tokio::time::interval(TIMER_RESOLUTION);
    timer_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut housekeeping_tick = tokio::time::interval(HOUSEKEEPING_INTERVAL);
    housekeeping_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut heartbeat_tick = tokio::time::interval(HOUSEKEEPING_INTERVAL);
    heartbeat_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut heartbeat_jobs = JoinSet::new();
    let mut interrupt = signal(SignalKind::interrupt()).map_err(Error::DaemonSignal)?;
    let mut terminate = signal(SignalKind::terminate()).map_err(Error::DaemonSignal)?;

    loop {
        tokio::select! {
            incoming = command_rx.recv() => {
                let Some(incoming) = incoming else {
                    break;
                };
                enqueue(
                    &mut queue,
                    active_work.as_ref(),
                    incoming.action,
                    incoming.workspace_id,
                    Some(incoming.response),
                );
            }
            event = events.next_event() => {
                match event? {
                    Some(event) => {
                        if let Some(workspace_id) = event.workspace_id {
                            enqueue(
                                &mut queue,
                                active_work.as_ref(),
                                Action::Refresh,
                                Some(workspace_id),
                                None,
                            );
                        } else {
                            enqueue(
                                &mut queue,
                                active_work.as_ref(),
                                Action::RefreshAll,
                                None,
                                None,
                            );
                        }
                    }
                    None => break,
                }
            }
            completion = workers.join_next(), if !workers.is_empty() => {
                if let Some(completion) = completion {
                    let (action, responses, result) = completion
                        .map_err(|error| Error::DaemonResponse(error.to_string()))?;
                    complete_responses(responses, &result);
                    if result.is_ok()
                        && matches!(
                            action,
                            Action::RefreshAll | Action::FilterCycle | Action::SidebarToggle
                        )
                    {
                        next_periodic_refresh =
                            periodic_deadline(timer_interval_seconds, Instant::now());
                    }
                    active_work = None;
                }
            }
            _ = timer_tick.tick() => {
                if next_periodic_refresh.is_some_and(|deadline| Instant::now() >= deadline) {
                    enqueue(
                        &mut queue,
                        active_work.as_ref(),
                        Action::RefreshAll,
                        None,
                        None,
                    );
                    next_periodic_refresh =
                        periodic_deadline(timer_interval_seconds, Instant::now());
                }
            }
            _ = housekeeping_tick.tick() => {
                match app.refresh_interval_seconds() {
                    Ok(seconds) if seconds != timer_interval_seconds => {
                        timer_interval_seconds = seconds;
                        next_periodic_refresh = periodic_deadline(seconds, Instant::now());
                    }
                    Ok(_) => {}
                    Err(error) => eprintln!("mergr: could not reload timer configuration: {error}"),
                }
            }
            _ = heartbeat_tick.tick(), if heartbeat_jobs.is_empty() => {
                let herdr = herdr.clone();
                heartbeat_jobs.spawn_blocking(move || herdr.is_plugin_enabled());
            }
            heartbeat = heartbeat_jobs.join_next(), if !heartbeat_jobs.is_empty() => {
                match heartbeat {
                    Some(Ok(Ok(true))) => {}
                    Some(Ok(Ok(false))) => break,
                    Some(Ok(Err(error))) => {
                        eprintln!("mergr: daemon heartbeat failed: {error}");
                    }
                    Some(Err(error)) => {
                        eprintln!("mergr: daemon heartbeat task failed: {error}");
                    }
                    None => {}
                }
            }
            _ = interrupt.recv() => break,
            _ = terminate.recv() => break,
        }
        if active_work.is_none() {
            active_work = start_next(&mut queue, &mut workers, &app);
        }
    }

    ipc_task.abort();
    workers.shutdown().await;
    heartbeat_jobs.shutdown().await;
    Ok(())
}

fn enqueue(
    queue: &mut VecDeque<QueuedWork>,
    active: Option<&ActiveWork>,
    mut action: Action,
    mut workspace_id: Option<String>,
    response: Option<oneshot::Sender<CommandResult>>,
) {
    if action == Action::Refresh && active.is_some_and(|work| work.action == Action::RefreshAll) {
        action = Action::RefreshAll;
        workspace_id = None;
    }

    if matches!(action, Action::Refresh | Action::RefreshAll) {
        let tail_start = queue
            .iter()
            .rposition(|work| !matches!(work.action, Action::Refresh | Action::RefreshAll))
            .map_or(0, |index| index + 1);

        if action == Action::RefreshAll {
            let mut responses = response.into_iter().collect::<Vec<_>>();
            let mut retained = queue.split_off(tail_start);
            while let Some(work) = retained.pop_front() {
                responses.extend(work.responses);
            }
            queue.push_back(QueuedWork {
                action,
                workspace_id: None,
                responses,
            });
            return;
        }

        if let Some(existing) = queue.iter_mut().skip(tail_start).find(|work| {
            work.action == Action::RefreshAll
                || (work.action == Action::Refresh && work.workspace_id == workspace_id)
        }) {
            if let Some(response) = response {
                existing.responses.push(response);
            }
            return;
        }
    }

    queue.push_back(QueuedWork {
        action,
        workspace_id,
        responses: response.into_iter().collect(),
    });
}

fn start_next(
    queue: &mut VecDeque<QueuedWork>,
    workers: &mut JoinSet<WorkCompletion>,
    app: &Arc<App>,
) -> Option<ActiveWork> {
    if !workers.is_empty() {
        return None;
    }
    let work = queue.pop_front()?;
    let active = ActiveWork {
        action: work.action,
    };
    let app = Arc::clone(app);
    workers.spawn_blocking(move || {
        let result = if work.action == Action::Refresh && work.workspace_id.is_none() {
            Err("refresh requires a workspace context".to_owned())
        } else {
            app.run(work.action, work.workspace_id.as_deref())
                .map(|()| format!("{} complete", work.action.as_str()))
                .map_err(|error| error.to_string())
        };
        (work.action, work.responses, result)
    });
    Some(active)
}

fn complete_responses(responses: Vec<oneshot::Sender<CommandResult>>, result: &CommandResult) {
    for response in responses {
        let result = match result {
            Ok(message) => Ok(message.clone()),
            Err(message) => Err(message.clone()),
        };
        let _ = response.send(result);
    }
}

fn periodic_deadline(seconds: u32, now: Instant) -> Option<Instant> {
    (seconds > 0).then(|| now + Duration::from_secs(u64::from(seconds)))
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::time::Instant;

    use super::periodic_deadline;

    #[test]
    fn periodic_deadline_uses_seconds() {
        let now = Instant::now();
        assert_eq!(
            periodic_deadline(60, now),
            Some(now + Duration::from_secs(60))
        );
        assert_eq!(periodic_deadline(0, now), None);
    }
}
