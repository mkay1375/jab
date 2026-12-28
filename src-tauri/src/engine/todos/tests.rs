use super::*;
use crate::storage::Store;
use std::sync::{OnceLock, Weak};

const ID: &str = "10000000-0000-4000-8000-000000000001";
const THREAD: &str = "20000000-0000-4000-8000-000000000002";
const PROMPT: &str = "  Review 'café'\n  with quotes: \"سلام\"  ";
const CWD: &str = if cfg!(windows) {
    r"C:\workspace\demo-project"
} else {
    "/workspace/demo-project"
};

const FAKE: Handoff = Handoff {
    improve_title: |_, _, _, _, _| panic!("Unexpected automatic title"),
    skills: |_, _, _| panic!("No skills requested"),
    prepare: |_, p, cwd, browsed| {
        assert!(!browsed);
        assert_eq!(p["id"], "demo");
        assert_eq!(cwd, CWD);
        Ok(())
    },
    require_empty: |p, cwd, thread| {
        assert_eq!(p["id"], "demo");
        assert_eq!((cwd, thread), (CWD, THREAD));
        Ok(())
    },
    prepare_wake: |_, p| {
        assert_eq!(p["id"], "demo");
        Ok(())
    },
    create: |p, cwd, title, model, reasoning, created| {
        assert_eq!(p["id"], "demo");
        assert_eq!(cwd, CWD);
        assert_eq!(title, "Review request");
        assert!(model.is_empty());
        assert!(reasoning.is_empty());
        created(THREAD)?;
        Ok(THREAD.into())
    },
    queue: |p, cwd, thread, id, prompt, reserve| {
        reserve()?;
        assert_eq!(p["id"], "demo");
        assert_eq!((cwd, thread, id), (CWD, THREAD, ID));
        assert_eq!(prompt, vec![json!({"type":"text","text":PROMPT})]);
        Ok(())
    },
    open: |p, thread| {
        assert_eq!(p["id"], "demo");
        assert_eq!(thread, THREAD);
        Ok(())
    },
    wake: |p, thread| {
        assert_eq!(p["id"], "demo");
        assert_eq!(thread, THREAD);
        Ok(())
    },
};

fn open(dir: &Path) -> Result<Arc<Engine>> {
    let mut b = Board::new(Store::open(dir, None)?)?;
    b.profiles = vec![
        json!({"id":"demo","home":"/demo/a","enabled":true,"name":"Demo"}),
        json!({"id":"other","home":"/demo/b","enabled":true,"name":"Other"}),
    ];
    Ok(Arc::new(Engine {
        state: Mutex::new(b),
        change: Box::new(|_| {}),
        notify: Box::new(|| {}),
        local: mpsc::sync_channel(1).0,
        git: mpsc::sync_channel(1).0,
        refresh_remote: Default::default(),
    }))
}

fn request(e: &Arc<Engine>, action: &str, v: Value) -> Result<Value> {
    e.execute(action, serde_json::from_value(json!({"body":v}))?)
}

fn save(e: &Arc<Engine>, id: &str) -> Result<Value> {
    request(
        e,
        "todo",
        json!({"action":"save","id":id,"instanceId":"demo","cwd":CWD,
        "title":" Review request ","note":"Local note","prompt":PROMPT}),
    )
}

fn send(e: &Arc<Engine>, f: &Handoff) -> Result<Value> {
    e.todo(TodoChange::Send { id: ID.into() }, f)
}

fn queue(e: &Arc<Engine>, f: &Handoff) -> Result<Value> {
    e.todo(TodoChange::Queue { id: ID.into() }, f)
}

fn skill() -> Value {
    json!({"name":"demo","path":Path::new(CWD).join("SKILL.md")})
}

#[test]
fn skills_survive_restart_and_are_checked_before_chat_creation() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let saved = request(
        &e,
        "todo",
        json!({"action":"save","id":ID,"instanceId":"demo","cwd":CWD,
        "title":"Review request","prompt":PROMPT,"skills":[skill()]}),
    )?;
    assert!(saved["drafts"][0].get("skills").is_none());
    drop(e);
    let e = open(dir.path())?;
    assert_eq!(
        request(&e, "todo_detail", json!({"id":ID}))?["skills"],
        json!([skill()])
    );
    let failed = send(
        &e,
        &Handoff {
            skills: |_, _, _| Ok(vec![]),
            create: |_, _, _, _, _, _| panic!("missing skill"),
            ..FAKE
        },
    )?;
    assert_eq!(failed["drafts"][0]["status"], "draft");
    send(
        &e,
        &Handoff {
            skills: |_, _, _| Ok(vec![skill()]),
            queue: |_, _, _, _, input, reserve| {
                let mut item = skill();
                item["type"] = json!("skill");
                assert_eq!(input, vec![json!({"type":"text","text":PROMPT}), item]);
                reserve()
            },
            ..FAKE
        },
    )?;
    assert!(Draft::find(&e.lock(), ID)?.status == Status::Queued);
    Ok(())
}

fn wake(e: &Arc<Engine>) -> Result<Value> {
    e.todo(
        TodoChange::Wake { id: ID.into() },
        &Handoff {
            create: |_, _, _, _, _, _| panic!("must not create another thread"),
            queue: |_, _, _, _, _, _| panic!("must not resubmit"),
            ..FAKE
        },
    )
}

fn merge(b: &Board, index: usize, count: Option<usize>, status: &str) -> Result<()> {
    b.merge(
        &b.profiles[index],
        vec![
            json!({"threadId":THREAD,"title":"Native name","updatedAt":now()/1000,
        "projectFolder":CWD,"userMessageCount":count,"codexStatus":status}),
        ],
        &HashMap::new(),
    )?;
    Ok(())
}

#[test]
fn saves_private_prompts_only_on_the_board() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let snap = save(&e, ID)?;
    assert!(!snap.to_string().contains("café"));
    assert_eq!(snap["drafts"][0]["note"], "Local note");
    assert_eq!(snap["drafts"][0]["status"], "draft");
    assert_eq!(snap["tasks"], json!([]));
    assert!(save(&e, "not-a-uuid").is_err());
    assert!(request(&e,"todo",json!({"action":"save","id":ID,"title":"Example","prompt":" ","instanceId":"demo","cwd":CWD})).is_err());
    assert!(request(
        &e,
        "todo",
        json!({"action":"send","id":ID,"threadId":THREAD})
    )
    .is_err());
    drop(e);
    let e = open(dir.path())?;
    assert_eq!(
        request(&e, "todo_detail", json!({"id":ID}))?["prompt"],
        PROMPT
    );
    request(&e, "todo", json!({"action":"delete","id":ID}))?;
    assert!(request(&e, "todo_detail", json!({"id":ID})).is_err());
    assert!(e
        .lock()
        .store
        .setting(&format!("codex-prompt/{ID}"))?
        .is_null());
    Ok(())
}

#[test]
fn reserves_before_io_then_links_exact_session_atomically() -> Result<()> {
    // Re-enter the engine from each fake external operation. No board mutex
    // may be held and a parallel scan cannot allocate a competing task.
    static OWNER: OnceLock<Weak<Engine>> = OnceLock::new();
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    OWNER.set(Arc::downgrade(&e)).unwrap();
    save(&e, ID)?;
    let queued = send(
        &e,
        &Handoff {
            create: |p, cwd, title, model, reasoning, created| {
                let e = OWNER.get().unwrap().upgrade().unwrap();
                let b = e.state.try_lock().unwrap();
                merge(&b, 0, Some(0), "Activity unavailable")?;
                assert!(b.store.tasks()?.is_empty());
                drop(b);
                assert!(save(&e, ID).is_err());
                assert!(send(&e, &FAKE).is_err());
                assert!(request(&e, "todo", json!({"action":"delete","id":ID})).is_err());
                assert!(request(&e, "instances", json!([]))
                    .unwrap_err()
                    .to_string()
                    .starts_with("Conflict:"));
                (FAKE.create)(p, cwd, title, model, reasoning, created)
            },
            queue: |p, cwd, thread, id, prompt, reserve| {
                let e = OWNER.get().unwrap().upgrade().unwrap();
                let b = e.state.try_lock().unwrap();
                assert!(Draft::find(&b, ID)?.status == Status::Created);
                drop(b);
                reserve()?;
                let b = e.state.try_lock().unwrap();
                let d = Draft::find(&b, ID)?;
                assert_eq!(d.thread_id.as_deref(), Some(THREAD));
                assert!(d.status == Status::Uncertain);
                assert_eq!(b.snapshot()?["drafts"][0]["status"], "sending");
                merge(&b, 0, Some(1), "Codex running")?;
                assert!(b.store.tasks()?.is_empty());
                (FAKE.queue)(p, cwd, thread, id, prompt, Box::new(|| Ok(())))
            },
            wake: |p, thread| {
                let e = OWNER.get().unwrap().upgrade().unwrap();
                let b = e.state.try_lock().unwrap();
                assert!(Draft::find(&b, ID)?.status == Status::Queued);
                (FAKE.wake)(p, thread)
            },
            ..FAKE
        },
    )?;
    assert_eq!(queued["drafts"][0]["status"], "queued");
    assert!(send(&e, &FAKE).is_err());
    let b = e.lock();
    merge(&b, 0, Some(0), "Activity unavailable")?;
    merge(&b, 1, Some(1), "Codex running")?;
    assert_eq!(b.drafts()?.len(), 1);
    let other = b.find("other-20000000-0000-4000-8000-000000000002")?;
    assert_ne!(other["id"], ID);
    assert!(other["note"].is_null());
    b.store.db.execute_batch("CREATE TRIGGER fail_write BEFORE INSERT ON tasks BEGIN SELECT RAISE(FAIL,'test write failure'); END;")?;
    assert!(merge(&b, 0, Some(1), "Codex running").is_err());
    assert_eq!(Draft::find(&b, ID)?.prompt(&b)?, PROMPT);
    b.store.db.execute_batch("DROP TRIGGER fail_write;")?;
    merge(&b, 0, None, "Waiting for input")?;
    merge(&b, 0, Some(1), "Last turn completed")?;
    assert!(b.drafts()?.is_empty());
    assert_eq!(b.store.tasks()?.len(), 2);
    drop(b);
    drop(e);
    let e = open(dir.path())?;
    assert!(save(&e, ID).is_err());
    let b = e.lock();
    let chat = b.find(ID)?;
    assert_eq!(chat["threadId"], THREAD);
    assert_eq!(chat["customTitle"], "Review request");
    assert_eq!(chat["note"], "Local note");
    assert!(!chat.to_string().contains("café"));
    assert!(b.store.setting(&format!("codex-prompt/{ID}"))?.is_null());
    Ok(())
}

#[test]
fn lost_ack_or_wake_failure_never_resubmits() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    assert!(wake(&e).is_err());
    let rejected = send(
        &e,
        &Handoff {
            prepare: |_, _, _, _| anyhow::bail!("Unavailable"),
            ..FAKE
        },
    )?;
    assert_eq!(rejected["drafts"][0]["status"], "draft");
    assert_eq!(rejected["drafts"][0]["error"], "Unavailable");
    let uncertain = send(
        &e,
        &Handoff {
            queue: |_, _, _, _, _, reserve| {
                reserve()?;
                anyhow::bail!("Lost acknowledgement")
            },
            wake: |_, _| panic!("not acknowledged"),
            ..FAKE
        },
    )?;
    assert_eq!(uncertain["drafts"][0]["status"], "uncertain");
    drop(e);
    let e = open(dir.path())?;
    assert!(send(&e, &FAKE).is_err());
    assert!(save(&e, ID).is_err());
    assert_eq!(wake(&e)?["drafts"][0]["status"], "uncertain");
    request(&e, "todo", json!({"action":"delete","id":ID}))?;
    save(&e, ID)?;
    let queued = send(
        &e,
        &Handoff {
            wake: |_, _| anyhow::bail!("Could not wake"),
            ..FAKE
        },
    )?;
    assert_eq!(queued["drafts"][0]["status"], "queued");
    assert_eq!(queued["drafts"][0]["error"], "Could not wake");
    assert!(wake(&e)?["drafts"][0]["error"].is_null());
    assert!(send(&e, &FAKE).is_err());
    merge(&e.lock(), 0, Some(1), "Activity unavailable")?;
    assert_eq!(e.lock().find(ID)?["threadId"], THREAD);
    Ok(())
}

#[test]
fn recover_both_sides_of_queue_reservation_and_check_destination() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let another = Uuid::new_v4().to_string();
    save(&e, ID)?;
    save(&e, &another)?;
    {
        let mut b = e.lock();
        b.active_handoffs.insert(another.clone(), Uuid::new_v4());
        b.active_handoffs.insert(ID.into(), Uuid::new_v4());
        let mut d = Draft::find(&b, ID)?;
        d.status = Status::Uncertain;
        d.thread_id = Some(THREAD.into());
        d.persist(&b)?;
        let drafts = b.drafts()?;
        assert_eq!(drafts::outstanding(&drafts, &b.profiles[0]), vec![THREAD]);
        assert!(drafts::outstanding(&drafts, &b.profiles[1]).is_empty());
    }
    drop(e);
    let e = open(dir.path())?;
    {
        let b = e.lock();
        assert!(Draft::find(&b, &another)?.status == Status::Draft);
        assert!(Draft::find(&b, ID)?.status == Status::Uncertain);
    }
    assert!(send(&e, &FAKE).is_err());
    e.lock().profiles[0]["home"] = json!("/demo/changed");
    assert!(wake(&e).is_err());
    assert!(e
        .todo(
            TodoChange::Send {
                id: another.clone()
            },
            &FAKE
        )
        .is_err());
    assert!(e.lock().snapshot()?["drafts"]
        .as_array()
        .unwrap()
        .iter()
        .all(|d| d["openUrl"].is_null()));
    e.lock().profiles[0]["home"] = json!("/demo/a");
    e.lock().profiles[0]["enabled"] = json!(false);
    assert!(wake(&e).is_err());
    e.lock().profiles[0]["enabled"] = json!(true);
    wake(&e)?;
    let b = e.lock();
    b.merge(
        &b.profiles[0],
        vec![
            json!({"threadId":THREAD,"title":"Native name","updatedAt":b.since()-86400,
        "projectFolder":CWD,"userMessageCount":1,"codexStatus":"Last turn completed"}),
        ],
        &HashMap::new(),
    )?;
    assert_eq!(b.snapshot()?["tasks"][0]["id"], ID);
    assert!(b.find(ID)?["note"].is_null());
    let saved = Draft::find(&b, ID)?;
    assert!(saved.status == Status::Review);
    assert_eq!(saved.prompt(&b)?, PROMPT);
    assert_eq!(saved.note, "Local note");
    Ok(())
}

#[test]
fn naming_failure_keeps_the_chat_and_only_queues_once_after_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    let saved = send(
        &e,
        &Handoff {
            create: |_, _, _, _, _, created| {
                created(THREAD)?;
                anyhow::bail!("Could not name this chat")
            },
            queue: |_, _, _, _, _, _| panic!("creator failed"),
            ..FAKE
        },
    )?;
    assert_eq!(saved["drafts"][0]["status"], "created");
    assert!(wake(&e).is_err());
    assert!(save(&e, ID).is_err());
    drop(e);
    let e = open(dir.path())?;
    for field in ["socket", "profile"] {
        e.lock().profiles[0][field] = json!("/demo/changed");
        merge(&e.lock(), 0, Some(0), "Activity unavailable")?;
        assert!(e.lock().store.tasks()?.is_empty());
        assert!(queue(&e, &FAKE).is_err());
        e.lock().profiles[0][field] = Value::Null;
    }
    merge(&e.lock(), 0, Some(0), "Activity unavailable")?;
    assert!(e.lock().store.tasks()?.is_empty());
    assert!(send(&e, &FAKE).is_err());
    let sent = queue(
        &e,
        &Handoff {
            create: |_, _, _, _, _, _| panic!("must reuse the same thread"),
            ..FAKE
        },
    )?;
    assert_eq!(sent["drafts"][0]["status"], "queued");
    assert!(send(&e, &FAKE).is_err());
    Ok(())
}

#[test]
fn failed_final_writes_release_the_reservation_without_a_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    e.lock().store.db.execute_batch(
        "CREATE TRIGGER final_write BEFORE INSERT ON settings
         WHEN NEW.key GLOB 'codex-draft/*' AND json_extract(NEW.payload,'$.status') IN ('draft','queued')
         BEGIN SELECT RAISE(FAIL, 'test write failure'); END;"
    )?;
    assert!(send(
        &e,
        &Handoff {
            prepare: |_, _, _, _| anyhow::bail!("Missing profile"),
            ..FAKE
        }
    )
    .is_err());
    assert_eq!(e.lock().snapshot()?["drafts"][0]["status"], "draft");
    assert!(send(&e, &FAKE).is_err());
    assert!(e.lock().active_handoffs.is_empty());
    assert_eq!(e.lock().snapshot()?["drafts"][0]["status"], "uncertain");
    e.lock()
        .store
        .db
        .execute_batch("DROP TRIGGER final_write;")?;
    assert!(send(&e, &FAKE).is_err());
    wake(&e)?;
    merge(&e.lock(), 0, Some(1), "Codex running")?;
    let b = e.lock();
    assert!(b.find(ID)?["note"].is_null());
    let saved = Draft::find(&b, ID)?;
    assert!(saved.status == Status::Review);
    assert_eq!(saved.prompt(&b)?, PROMPT);
    assert_eq!(saved.note, "Local note");
    Ok(())
}

#[cfg(unix)]
#[test]
fn changing_symlink_targets_invalidates_saved_and_queued_destinations() -> Result<()> {
    use std::{fs, os::unix::fs::symlink};
    for field in ["home", "profile"] {
        let dir = tempfile::tempdir()?;
        let e = open(dir.path())?;
        let a = tempfile::tempdir()?;
        let b = tempfile::tempdir()?;
        let alias = dir.path().join("account");
        symlink(a.path(), &alias)?;
        e.lock().profiles[0][field] = json!(alias);
        save(&e, ID)?;
        fs::remove_file(&alias)?;
        symlink(b.path(), &alias)?;
        assert!(send(&e, &FAKE).is_err());
        fs::remove_file(&alias)?;
        symlink(a.path(), &alias)?;
        send(&e, &FAKE)?;
        fs::remove_file(&alias)?;
        symlink(b.path(), &alias)?;
        assert!(wake(&e).is_err());
        assert!(e.todo(TodoChange::Open { id: ID.into() }, &FAKE).is_err());
        let b = e.lock();
        assert!(drafts::outstanding(&b.drafts()?, &b.profiles[0]).is_empty());
    }
    Ok(())
}

#[test]
fn setup_failures_keep_the_first_send_available_and_external_turns_leave_a_draft() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    let saved = send(
        &e,
        &Handoff {
            queue: |_, _, _, _, _, _| anyhow::bail!("Helper unavailable before initialize"),
            ..FAKE
        },
    )?;
    assert_eq!(saved["drafts"][0]["status"], "created");
    let checked = queue(
        &e,
        &Handoff {
            require_empty: |_, _, _| anyhow::bail!("Already used"),
            wake: |_, _| panic!("must not wake an existing chat"),
            ..FAKE
        },
    )?;
    assert_eq!(checked["drafts"][0]["error"], "Already used");
    assert_eq!(checked["drafts"][0]["status"], "created");
    let b = e.lock();
    merge(&b, 0, None, "Last recorded turn is in progress")?;
    let draft = Draft::find(&b, ID)?;
    assert!(draft.status == Status::Draft);
    assert!(draft.thread_id.is_none());
    assert_eq!(draft.prompt(&b)?, PROMPT);
    let tasks = b.store.tasks()?;
    assert_eq!(tasks.len(), 1);
    assert_ne!(tasks[0]["id"], ID);
    assert!(tasks[0]["note"].is_null());
    drop(b);
    // A stale Queue prompt click must never start another thread.
    assert!(queue(&e, &FAKE).is_err());
    Ok(())
}

#[test]
fn recorded_turn_without_message_count_promotes_an_attempted_todo() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    send(&e, &FAKE)?;
    let b = e.lock();
    merge(&b, 0, None, "Last recorded turn is in progress")?;
    assert!(b.drafts()?.is_empty());
    assert_eq!(b.find(ID)?["note"], "Local note");
    Ok(())
}

#[cfg(unix)]
#[test]
fn replacing_a_project_requires_saving_the_destination_again() -> Result<()> {
    use std::{fs, os::unix::fs::symlink};
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let a = tempfile::tempdir()?;
    let b = tempfile::tempdir()?;
    let alias = dir.path().join("project");
    symlink(a.path(), &alias)?;
    let fields = json!({"action":"save","id":ID,"instanceId":"demo","cwd":alias,"title":"Review","prompt":PROMPT});
    request(&e, "todo", fields.clone())?;
    fs::remove_file(&alias)?;
    symlink(b.path(), &alias)?;
    let error = send(&e, &FAKE).unwrap_err();
    assert!(error.to_string().contains("project folder changed"));
    request(&e, "todo", fields)?;
    let board = e.lock();
    Draft::find(&board, ID)?.profile(&board)?;
    Ok(())
}

#[test]
fn fresh_thread_used_before_queue_keeps_its_unsent_prompt() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    let checked = send(
        &e,
        &Handoff {
            require_empty: |_, _, _| anyhow::bail!("Already used"),
            wake: |_, _| panic!("must not wake an existing chat"),
            ..FAKE
        },
    )?;
    assert_eq!(checked["drafts"][0]["status"], "created");
    assert_eq!(checked["drafts"][0]["error"], "Already used");
    let b = e.lock();
    merge(&b, 0, Some(1), "Codex running")?;
    assert_eq!(Draft::find(&b, ID)?.prompt(&b)?, PROMPT);
    assert_ne!(b.store.tasks()?[0]["id"], ID);
    Ok(())
}

#[test]
fn awaiting_a_thread_id_keeps_known_sessions_up_to_date() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    let mut b = e.lock();
    merge(&b, 0, Some(1), "Codex running")?;
    b.active_handoffs.insert(ID.into(), Uuid::new_v4());
    b.merge(&b.profiles[0],vec![
        json!({"threadId":THREAD,"title":"Updated chat","updatedAt":now()/1000,"userMessageCount":2,"codexStatus":"Last turn completed"}),
        json!({"threadId":"unbound","title":"Possible new chat","updatedAt":now()/1000}),
    ],&HashMap::new())?;
    let rows = b.store.tasks()?;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["title"], "Updated chat");
    Ok(())
}

#[test]
fn fresh_reservation_rejects_an_existing_session_owner() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    send(
        &e,
        &Handoff {
            create: |_, _, _, _, _, created| {
                created(THREAD)?;
                anyhow::bail!("Naming failed")
            },
            ..FAKE
        },
    )?;
    e.lock().store.put(
        &json!({"id":"existing","instanceId":"demo","threadId":THREAD,
        "title":"Existing chat","updatedAt":now()/1000}),
    )?;
    let reply = queue(
        &e,
        &Handoff {
            wake: |_, _| panic!("must not wake existing chat"),
            ..FAKE
        },
    )?;
    assert_eq!(reply["drafts"][0]["status"], "created");
    assert!(text(&reply["drafts"][0]["error"]).contains("already linked"));
    assert!(Draft::find(&e.lock(), ID)?.status == Status::Created);
    Ok(())
}

#[test]
fn loading_history_before_or_after_promotion_keeps_the_linked_task_open() -> Result<()> {
    for load_first in [false, true] {
        let dir = tempfile::tempdir()?;
        let e = open(dir.path())?;
        save(&e, ID)?;
        send(&e, &FAKE)?;
        let mut b = e.lock();
        let earlier = b.since() - 86400;
        if load_first {
            b.load_more_history(None)?;
        }
        b.merge(&b.profiles[0],vec![json!({"threadId":THREAD,"title":"Previous chat","updatedAt":earlier,"userMessageCount":1})],&HashMap::new())?;
        if !load_first {
            b.load_more_history(None)?;
        }
        assert_eq!(b.task_column(&b.find(ID)?), "open");
    }
    Ok(())
}

#[test]
fn promotion_outside_history_only_supplements_the_linked_chat() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    save(&e, ID)?;
    send(&e, &FAKE)?;
    let b = e.lock();
    let earlier = b.since() - 3 * 86400;
    let incoming = vec![
        json!({"threadId":THREAD,"title":"Previous chat","updatedAt":earlier,"userMessageCount":1}),
        json!({"threadId":"unrelated","title":"Other chat","updatedAt":earlier,"userMessageCount":1}),
    ];
    b.merge(&b.profiles[0], incoming.clone(), &HashMap::new())?;
    b.merge(&b.profiles[0], incoming, &HashMap::new())?;
    let snapshot = b.snapshot()?;
    let tasks = snapshot["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    let promoted = tasks.iter().find(|task| task["id"] == ID).unwrap();
    assert_eq!(promoted["updatedAt"], earlier);
    let linked = promoted["todoLinkedAt"].as_i64().unwrap();
    assert!(linked >= b.since());
    let visible = index(b.visible()?);
    let ids = |p, since| drafts::discovery_ids(&[], &visible, p, since);
    assert_eq!(ids(&b.profiles[0], b.since()), vec![THREAD]);
    assert!(ids(&b.profiles[1], b.since()).is_empty());
    assert!(ids(&b.profiles[0], earlier).is_empty());
    assert!(ids(&b.profiles[0], linked + 1).is_empty());
    Ok(())
}

#[test]
fn untitled_drafts_use_a_bounded_preview_until_codex_names_the_thread() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    assert_eq!(
        initial_title("one two three four five six seven eight"),
        "one two three four five six seven"
    );
    let preview = format!("{}👩‍💻", "a".repeat(59));
    assert_eq!(drafts::preview(&preview), preview);
    assert_eq!(
        drafts::preview(&format!("{preview}more")),
        format!("{preview}…")
    );
    let snap = request(
        &e,
        "todo",
        json!({"action":"save","id":ID,"instanceId":"demo","cwd":CWD,
      "title":"  ","note":"Local note","prompt":PROMPT}),
    )?;
    let draft = &snap["drafts"][0];
    assert_eq!(draft["title"], "");
    assert!(draft["savedAt"].is_i64());
    assert_eq!(draft["preview"], "Review 'café' with quotes: \"سلام\"");
    drop(e);
    let e = open(dir.path())?;
    send(
        &e,
        &Handoff {
            improve_title: |engine, draft, thread, initial, prompt| {
                assert_eq!(thread, THREAD);
                assert_eq!(initial, initial_title(PROMPT));
                assert_eq!(prompt, PROMPT);
                assert!(Draft::find(&engine.lock(), &draft.id).unwrap().status == Status::Queued);
            },
            create: |_, _, title, _, _, created| {
                assert_eq!(title, initial_title(PROMPT));
                created(THREAD)?;
                Ok(THREAD.into())
            },
            ..FAKE
        },
    )?;
    let b = e.lock();
    let unnamed = || {
        b.merge(&b.profiles[0],vec![json!({"threadId":THREAD,"title":PROMPT,
        "unnamedThread":true,"updatedAt":now()/1000,"userMessageCount":1,"codexStatus":"Codex running"})],&HashMap::new())
    };
    unnamed()?;
    unnamed()?;
    let task = b.find(ID)?;
    assert_eq!(task["title"], draft["preview"]);
    assert!(task["customTitle"].is_null());
    assert_eq!(task["note"], "Local note");
    merge(&b, 0, Some(1), "Codex running")?;
    unnamed()?;
    assert_eq!(b.find(ID)?["title"], "Native name");
    Ok(())
}

#[test]
fn picked_folder_is_scoped_to_one_draft_and_destination() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let cwd = dir.path().to_str().unwrap();
    let save_picked = |id: &str, instance: &str, path: &str| {
        request(
            &e,
            "todo",
            json!({"action":"save","id":id,"instanceId":instance,"cwd":path,"browsed":true,
        "title":"Review request","prompt":PROMPT}),
        )
    };
    assert!(save_picked(ID, "demo", cwd).is_err());
    let p = e.lock().profiles[0].clone();
    e.lock().picked_folder = Some(drafts::PickedFolder::new(ID, &p, cwd));
    assert!(save_picked(THREAD, "demo", cwd).is_err());
    assert!(save_picked(ID, "other", cwd).is_err());
    assert!(save_picked(ID, "demo", dir.path().parent().unwrap().to_str().unwrap()).is_err());
    save_picked(ID, "demo", cwd)?;
    assert!(e.lock().picked_folder.is_none());
    save_picked(ID, "demo", cwd)?;
    assert!(Draft::find(&e.lock(), ID)?.browsed);
    assert!(save_picked(ID, "other", cwd).is_err());
    save(&e, ID)?;
    assert!(!Draft::find(&e.lock(), ID)?.browsed);
    Ok(())
}

#[test]
fn saved_model_is_validated_and_used_after_reopening() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let mut fields = json!({"action":"save","id":ID,"instanceId":"demo","cwd":CWD,
        "prompt":PROMPT,"title":"Review request","model":"--invalid"});
    assert!(request(&e, "todo", fields.clone()).is_err());
    fields["model"] = json!("demo-large");
    fields["reasoning"] = json!("invalid");
    assert!(request(&e, "todo", fields.clone()).is_err());
    fields["reasoning"] = json!("high");
    let snap = request(&e, "todo", fields)?;
    assert_eq!(snap["drafts"][0]["model"], "demo-large");
    assert_eq!(snap["drafts"][0]["reasoning"], "high");
    drop(e);
    let e = open(dir.path())?;
    send(
        &e,
        &Handoff {
            create: |_, _, _, model, reasoning, created| {
                assert_eq!(model, "demo-large");
                assert_eq!(reasoning, "high");
                created(THREAD)?;
                Ok(THREAD.into())
            },
            ..FAKE
        },
    )?;
    assert!(Draft::find(&e.lock(), ID)?.status == Status::Queued);
    Ok(())
}

#[test]
fn missing_untitled_chat_returns_to_draft_only_before_submission() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    request(
        &e,
        "todo",
        json!({"action":"save","id":ID,"instanceId":"demo","cwd":CWD,"prompt":PROMPT,"reasoning":"high"}),
    )?;
    let interrupted = Handoff {
        create: |_, _, _, _, _, created| {
            created(THREAD)?;
            anyhow::bail!("Helper exited")
        },
        ..FAKE
    };
    send(&e, &interrupted)?;
    let missing = Handoff {
        create: |_, _, _, _, _, _| panic!("no automatic replacement"),
        queue: |_, _, _, _, _, _| Err(platform::MissingTodoThread.into()),
        ..FAKE
    };
    let snapshot = queue(&e, &missing)?;
    assert_eq!(snapshot["drafts"][0]["status"], "draft");
    assert!(queue(&e, &missing).is_err());
    {
        let b = e.lock();
        let d = Draft::find(&b, ID)?;
        assert!(d.thread_id.is_none());
        assert_eq!(d.reasoning, "high");
        assert_eq!(d.prompt(&b)?, PROMPT);
    }
    send(&e, &interrupted)?;
    let snapshot = queue(
        &e,
        &Handoff {
            queue: |_, _, _, _, _, reserve| {
                reserve()?;
                Err(platform::MissingTodoThread.into())
            },
            ..missing
        },
    )?;
    assert_eq!(snapshot["drafts"][0]["status"], "uncertain");
    assert!(send(&e, &interrupted).is_err());
    Ok(())
}

#[cfg(windows)]
#[test]
fn replacing_a_windows_project_invalidates_the_saved_destination() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    let project = dir.path().join("project");
    std::fs::create_dir(&project)?;
    let fields = json!({"action":"save","id":ID,"instanceId":"demo","cwd":project,"title":"Review","prompt":PROMPT});
    request(&e, "todo", fields.clone())?;
    std::fs::rename(&project, dir.path().join("previous"))?;
    std::fs::create_dir(&project)?;
    assert!(send(&e, &FAKE)
        .unwrap_err()
        .to_string()
        .contains("project folder changed"));
    request(&e, "todo", fields)?;
    let board = e.lock();
    Draft::find(&board, ID)?.profile(&board)?;
    Ok(())
}

#[cfg(windows)]
#[test]
fn old_windows_drafts_require_confirmation_before_start() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = open(dir.path())?;
    e.lock().profiles[0]["home"] = json!(dir.path());
    save(&e, ID)?;
    {
        let board = e.lock();
        let mut old = Draft::find(&board, ID)?;
        old.target[1] = Value::Null;
        old.persist(&board)?;
    }
    assert!(send(&e, &FAKE)
        .unwrap_err()
        .to_string()
        .contains("save this Todo again"));
    save(&e, ID)?;
    send(&e, &FAKE)?;
    Ok(())
}
