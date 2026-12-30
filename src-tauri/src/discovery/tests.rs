use super::*;
use std::{fs, io::Write};

const URL: &str = "https://github.com/acme/widget/pull/42";
#[test]
fn reads_live_wal_and_exclusive_pages() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let profile = json!({"id":"personal","home":tmp.path()});
    let state = Connection::open(tmp.path().join("state_10.sqlite"))?;
    fs::write(tmp.path().join("state_9.sqlite"), "old")?;
    state.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE threads(id,created_at,updated_at,source,archived,thread_source,name,git_origin_url);
 CREATE TABLE thread_attachments(thread_id,attachment_type,identity_key,payload);
 INSERT INTO threads VALUES ('a',1,2,'cli',0,'user','First','git@github.com:acme/widget.git'),('b',1,2,'cli',1,'user','Archived',NULL),('c',1,2,'cli',0,'subagent','Hidden',NULL);")?;
    let history = Connection::open(tmp.path().join("thread_history_1.sqlite"))?;
    history.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE thread_turns(thread_id,status,rollout_ordinal,turn_id,started_at,completed_at,final_agent_item_id);
 CREATE TABLE thread_items(thread_id,rollout_ordinal,item_id,item_type,item_json);
 INSERT INTO thread_turns VALUES ('a','completed',2,'turn',10,20,51);")?;
    for i in 1..=51 {
        let message = json!({"type":"agentMessage","text":format!("{i} {URL}")});
        history.execute(
            "INSERT INTO thread_items VALUES ('a',?1,?1,'agentMessage',?2)",
            (i, message.to_string()),
        )?;
    }
    let tasks = discover(&profile, 2, &[])?.0;
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["turn"]["completedAt"], 20000);
    assert_eq!(tasks[0]["repo"]["name"], "widget");
    assert_eq!(tasks[0]["pullSuggestions"], json!([parse_pull(URL)]));
    assert!(tasks[0]["pull"].is_null());
    state.execute(
        "INSERT INTO thread_attachments VALUES ('a','pull_request','key',?1)",
        [json!({"url":URL}).to_string()],
    )?;
    assert_eq!(discover(&profile, 2, &[])?.0[0]["linkSource"], "attachment");
    assert!(discover(&profile, 3, &[])?.0.is_empty());
    let page = conversation(&profile, "a", None)?;
    assert_eq!(arr(&page["messages"]).len(), 50);
    assert_eq!(page["nextCursor"], "2");
    let last = conversation(&profile, "a", Some("2"))?;
    assert_eq!(last["messages"][0]["text"], format!("1 {URL}"));
    assert!(last["nextCursor"].is_null());
    let mut offline = profile.clone();
    offline["socket"] = json!(tmp.path().join("unavailable.sock"));
    // Interactive history can fall back. The briefing must preserve positions.
    assert!(conversation(&offline, "a", None).is_ok());
    assert!(project_conversation(&offline, "a", None).is_err());
    assert!(current_project_reply(&history, "a", "turn")?);
    history.execute(
        "INSERT INTO thread_turns VALUES ('a','completed',1,'prior',10,19,1000)",
        [],
    )?;
    assert!(!current_project_reply(&history, "a", "turn")?);
    history.execute(
        "UPDATE thread_turns SET final_agent_item_id=50 WHERE turn_id='prior'",
        [],
    )?;
    assert!(current_project_reply(&history, "a", "turn")?);
    assert!(!current_project_reply(&history, "a", "newer-turn")?);
    assert!(!current_project_reply(&history, "a", "")?);
    assert!(project_history(&profile, "a", "turn", |_, _| panic!("unverified rollout")).is_err());
    let rollout = tmp.path().join("a.jsonl");
    fs::write(
        &rollout,
        concat!(
        "{\"type\":\"session_meta\",\"payload\":{\"id\":\"a\"}}\n",
        "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"turn\"}}\n",
    ),
    )?;
    state.execute_batch("ALTER TABLE threads ADD COLUMN rollout_path TEXT")?;
    state.execute(
        "UPDATE threads SET rollout_path=?1 WHERE id='a'",
        [rollout.to_str().unwrap()],
    )?;
    for kind in ["", " ", "commandExecution"] {
        history.execute(
            "UPDATE thread_items SET item_type=?1 WHERE thread_id='a' AND item_id=50",
            [kind],
        )?;
        assert!(
            project_history(&profile, "a", "turn", |_, _| panic!("invalid positions")).is_err()
        );
    }
    history.execute(
        "UPDATE thread_items SET item_type='agentMessage' WHERE thread_id='a' AND item_id=50",
        [],
    )?;
    let (complete, verified) = project_history(&profile, "a", "turn", |read, _| {
        // A concurrent WAL commit must not replace the replies just verified.
        history
            .execute(
                "DELETE FROM thread_items WHERE thread_id='a' AND item_id=51",
                [],
            )
            .unwrap();
        let page = read(None).unwrap();
        assert_eq!(page["messages"][49]["text"], format!("51 {URL}"));
        true
    })?;
    assert!(complete && verified);
    assert!(!current_project_reply(&history, "a", "turn")?);
    history.execute_batch("INSERT INTO thread_items VALUES
        ('b',1,1,'userMessage','{}'),
        ('b',2,2,'userMessage','{\"type\":\"userMessage\",\"content\":[{\"type\":\"text\",\"text\":\"middle\"}]}'),
        ('b',3,3,'agentMessage','{\"type\":\"agentMessage\"}')")?;
    let malformed = conversation(&profile, "b", None)?;
    assert_eq!(
        malformed["messages"],
        json!([
            {"role":"You","text":""},
            {"role":"You","text":"middle"},
            {"role":"Codex","text":""}
        ])
    );
    Ok(())
}

#[test]
fn final_messages_are_scoped_to_their_turn() -> Result<()> {
    let db = Connection::open_in_memory()?;
    db.execute_batch(
        r#"CREATE TABLE thread_turns(thread_id,turn_id,rollout_ordinal,status,final_agent_item_id);
           CREATE TABLE thread_items(thread_id,turn_id,item_id,item_type,item_json,
               PRIMARY KEY(thread_id,turn_id,item_id));
           INSERT INTO thread_turns VALUES ('a','latest',2,'completed','answer');
           INSERT INTO thread_items VALUES
               ('a','earlier','answer','agentMessage','{"type":"agentMessage","text":"old"}'),
               ('a','latest','answer','agentMessage','{"type":"agentMessage","text":"new"}');"#,
    )?;
    let mut queries = history_queries(&db)?;
    let result = history(&mut queries, "a")?;
    assert_eq!(result.messages, ["new"]);
    Ok(())
}

#[test]
fn rollout_resets_questions_counts_messages_and_tracks_turns() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("session.jsonl");
    let mut f = fs::File::create(&path)?;
    let scan = || rollout::scan(tmp.path(), &path).unwrap();
    writeln!(
        f,
        "{}",
        json!({"type":"event_msg","timestamp":"2025-01-01T00:00:00Z","payload":{"type":"task_started","turn_id":"turn"}})
    )?;
    writeln!(
        f,
        "{}",
        json!({"type":"response_item","payload":{"type":"function_call","name":"request_user_input_async","call_id":"q"}})
    )?;
    writeln!(
        f,
        "{}",
        json!({"type":"response_item","payload":{"type":"function_call_output","output":"{\"accepted\":true}","call_id":"q"}})
    )?;
    assert_eq!(scan().status, "waitingForInput");
    assert_eq!(scan().turn["id"], "turn");
    write!(
        f,
        "{}",
        json!({"type":"event_msg","payload":{"type":"user_message"}})
    )?;
    assert_eq!(scan().count, 0);
    writeln!(f)?;
    let sync_started = Instant::now();
    assert_eq!(scan().status, "inProgress");
    writeln!(
        f,
        "{}",
        json!({"type":"event_msg","timestamp":"2025-01-01T00:01:00Z","payload":{"type":"task_complete","last_agent_message":"Done."}})
    )?;
    // The writer is still open and no database or watcher event is needed.
    assert!(rollout::active_changed(sync_started));
    assert_eq!(scan().count, 1);
    assert_eq!(scan().turn["id"], "turn");
    fs::write(&path, "malformed\n")?;
    assert_eq!(scan().count, 0);
    Ok(())
}
#[test]
fn ownership_requires_correlated_final_success() {
    for (cmd, owned) in [
        ("gh pr create --fill", true),
        ("gh pr view", false),
        ("gh pr create --dry-run", false),
        ("gh pr create; echo fake", false),
    ] {
        let mut ev = evidence::Evidence::default();
        let args = json!({"cmd":cmd,"prefix_rule":["gh","pr","create"]});
        ev.record(&json!({"type":"custom_tool_call","name":"exec","input":format!("const result = await tools.exec_command({args}); text(result);"),"call_id":"a"}));
        ev.record(&json!({"type":"custom_tool_call_output","call_id":"a","output":json!({"output":URL,"session_id":3}).to_string()}));
        assert!(ev.pulls.is_empty());
        ev.record(&json!({"type":"function_call","name":"write_stdin","arguments":"{\"session_id\":3,\"chars\":\"\"}","call_id":"b"}));
        ev.record(&json!({"type":"function_call_output","call_id":"b","output":"Chunk ID: 123\nWall time: 1.0 seconds\nProcess exited with code 0\nOutput:\n"}));
        assert_eq!(ev.pulls.len(), usize::from(owned))
    }
}
#[test]
fn rejects_untrusted_links() {
    for link in [
        "https://example.invalid/x/y/pull/1",
        "https://github.com/x/y/pull/0",
        "http://github.com/x/y/pull/1",
        "https://x@github.com/x/y/pull/1",
        "https://github.com/x/y/pull/12;ls",
    ] {
        assert!(parse_pull(link).is_none())
    }
}

#[test]
fn unprinted_input_invalidates_pending_creation() {
    let mut ev = evidence::Evidence::default();
    for (id, input, results) in [
        (
            "a",
            r#"text(await tools.exec_command({cmd:"gh pr create --fill"}));"#,
            vec![json!({"session_id":3,"output":""})],
        ),
        (
            "b",
            r#"await tools.write_stdin({session_id:3,chars:"echo fake"});"#,
            vec![],
        ),
        (
            "c",
            r#"text(await tools.write_stdin({session_id:3,chars:""}));"#,
            vec![json!({"exit_code":0,"output":URL})],
        ),
    ] {
        ev.record(&json!({"type":"custom_tool_call","name":"exec","input":input,"call_id":id}));
        let output = results
            .iter()
            .map(|v| json!({"text":v.to_string()}))
            .collect::<Vec<_>>();
        ev.record(&json!({"type":"custom_tool_call_output","call_id":id,"output":output}));
    }
    assert!(ev.pulls.is_empty())
}

#[test]
fn generated_chats_follow_personal_rules_after_a_follow_up() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let profile = json!({"id":"personal","home":tmp.path()});
    let state = Connection::open(tmp.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id,created_at,updated_at,source,archived,thread_source);
         INSERT INTO threads VALUES
            ('auto',1,5,'vscode',0,'agent_created_thread'),
            ('review',1,4,'appServer',0,'guardian_review'),
            ('child',1,3,'subAgent',0,'agent'),
            ('legacy',1,2,'cli',0,NULL);",
    )?;
    let history = Connection::open(tmp.path().join("thread_history_1.sqlite"))?;
    history.execute_batch(
        "CREATE TABLE thread_turns(thread_id,status,rollout_ordinal,turn_id,started_at,completed_at,final_agent_item_id);
         CREATE TABLE thread_items(thread_id,rollout_ordinal,item_id,item_type,item_json);
         INSERT INTO thread_turns VALUES ('auto','failed',2,'failure',10,20,NULL);
         INSERT INTO thread_items VALUES ('auto',1,1,'userMessage','{}');"
    )?;
    let tasks = discover(&profile, 0, &[])?.0;
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0]["codexGenerated"], true);
    assert_eq!(tasks[0]["turn"]["id"], "failure");
    assert_eq!(tasks[0]["codexStatus"], "Last turn failed");
    history.execute(
        "UPDATE thread_turns SET status='completed' WHERE thread_id='auto'",
        [],
    )?;
    let silent = discover(&profile, 0, &[])?.0;
    assert_eq!(silent[0]["turn"]["id"], "failure");
    assert_eq!(silent[0]["codexStatus"], "Last turn completed");
    assert_eq!(tasks[1]["codexGenerated"], false);
    history.execute(
        "INSERT INTO thread_items VALUES ('auto',3,2,'userMessage','{}')",
        [],
    )?;
    let continued = discover(&profile, 0, &[])?.0;
    assert_eq!(continued[0]["generatedOrigin"], true);
    assert_eq!(continued[0]["codexGenerated"], false);
    Ok(())
}

#[test]
fn old_handoffs_use_exact_ids_without_widening_discovery() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let profile = json!({"id":"personal","home":tmp.path()});
    let state = Connection::open(tmp.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id TEXT PRIMARY KEY,created_at,updated_at,source,archived,thread_source);
         INSERT INTO threads VALUES
            ('monday',300000,300001,'appServer',0,'user'),
            ('friday',1,2,'appServer',0,'user'),
            ('unrelated',1,2,'appServer',0,'user'),
            ('archived',1,2,'appServer',1,'user'),
            ('review',1,2,'appServer',0,'guardian_review'),
            ('child',1,2,'subAgent',0,'agent');",
    )?;
    let history = Connection::open(tmp.path().join("thread_history_1.sqlite"))?;
    history.execute_batch(
        "CREATE TABLE thread_turns(thread_id,status,rollout_ordinal,turn_id,started_at,completed_at,final_agent_item_id);
         CREATE TABLE thread_items(thread_id,rollout_ordinal,item_id,item_type,item_json);
         INSERT INTO thread_items VALUES ('friday',1,1,'userMessage','{}');",
    )?;
    let outstanding = [
        "monday", "friday", "friday", "archived", "review", "child", "missing",
    ];
    let (tasks, warning) = discover(&profile, 300000, &outstanding)?;
    assert!(warning.is_none());
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0]["threadId"], "monday");
    assert_eq!(tasks[1]["threadId"], "friday");
    assert_eq!(tasks[1]["userMessageCount"], 1);

    // Keep live socket activity for a thread that is already in the window.
    let live = json!({"threadId":"monday","codexStatus":"Codex running"});
    let (combined, warning) = include_outstanding(&profile, vec![live.clone()], &outstanding);
    assert!(warning.is_none());
    assert_eq!(combined, vec![live.clone(), tasks[1].clone()]);
    state.execute_batch("DROP TABLE threads")?;
    let (combined, warning) = include_outstanding(&profile, vec![live.clone()], &outstanding);
    assert_eq!(combined, vec![live]);
    assert!(warning.is_some());
    Ok(())
}

#[test]
fn first_message_supplements_an_idle_socket_listing_without_exposing_text() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"id":"demo","home":dir.path()});
    let state = Connection::open(dir.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id TEXT PRIMARY KEY, created_at, updated_at, source, archived, name, first_user_message);
        INSERT INTO threads VALUES
            ('empty',1,2,'appServer',0,'Named thread',''),
            ('used',1,2,'appServer',0,'Named thread','private message');"
    )?;
    let (tasks, warning) = include_outstanding(
        &profile,
        vec![
            json!({"threadId":"used","codexStatus":"Codex reported an error",
                    "title":"Live name","branch":"feature","pull":{"number":19}}),
        ],
        &["used", "empty"],
    );
    assert!(warning.is_none());
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0]["threadId"], "used");
    assert_eq!(tasks[0]["codexStatus"], "Codex reported an error");
    assert_eq!(tasks[0]["title"], "Live name");
    assert_eq!(tasks[0]["branch"], "feature");
    assert_eq!(tasks[0]["pull"]["number"], 19);
    assert!(started(&tasks[0]));
    assert!(tasks[0]["userMessageCount"].is_null());
    assert!(!tasks[0].to_string().contains("private message"));
    assert!(!started(&tasks[1]));
    let path = dir.path().join("rollout.jsonl");
    fs::write(
        &path,
        "{\"type\":\"event_msg\",\"payload\":{\"type\":\"turn_aborted\"}}\n",
    )?;
    state.execute_batch("ALTER TABLE threads ADD COLUMN rollout_path TEXT;")?;
    state.execute(
        "UPDATE threads SET rollout_path=?1 WHERE id='empty'",
        [path.to_str().unwrap()],
    )?;
    let (tasks, warning) = include_outstanding(
        &profile,
        vec![json!({"threadId":"empty","codexStatus":"Codex reported an error"})],
        &["empty"],
    );
    assert!(warning.is_none());
    assert_eq!(tasks[0]["codexStatus"], "Codex reported an error");
    assert!(started(&tasks[0]));
    Ok(())
}

fn creation_call(child: &str) -> Value {
    json!({
        "type":"mcpToolCall","server":"codex_app","tool":"create_thread","status":"completed",
        "arguments":{"prompt":"ignored"},
        "result":{"content":[{"type":"text","text":json!({"threadId":child,"extra":"private"}).to_string()}]}
    })
}

#[test]
fn creation_cache_skips_unchanged_items_and_retries_unfinished_calls() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("thread_history_1.sqlite");
    let writer = Connection::open(&path)?;
    writer.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE thread_history_projection_state(
             thread_id TEXT PRIMARY KEY, next_rollout_byte_offset, next_rollout_ordinal,
             items_revision, items_revision_byte_offset);
         INSERT INTO thread_history_projection_state VALUES
             ('parent',100,1,'a',100), ('empty',100,1,'b',100), ('active',100,1,'c',100);
         CREATE TABLE items(thread_id TEXT PRIMARY KEY, item_json, blocked DEFAULT 0);
         CREATE VIEW thread_items AS SELECT thread_id, item_json, 1 AS rollout_ordinal,
             CASE WHEN blocked THEN json('unexpected scan')
                  WHEN item_json='{}' THEN 'userMessage'
                  ELSE 'mcpToolCall' END AS item_type
             FROM items;",
    )?;
    let mut pending = creation_call("new");
    pending["status"] = json!("inProgress");
    writer.execute(
        "INSERT INTO items(thread_id,item_json) VALUES ('parent',?1),('empty','{}'),('active',?2)",
        (creation_call("child"), pending),
    )?;
    let reader = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let scan = || -> Result<_> {
        let mut tasks = ["parent", "empty", "active"].map(|id| json!({"threadId":id}));
        creations::collect(&reader, &mut tasks)?;
        Ok(tasks.map(|t| t["createdThreadIds"].clone()))
    };
    assert_eq!(scan()?, [json!(["child"]), Value::Null, Value::Null]);

    // Reading either unchanged thread now fails, even just to count tool calls.
    writer.execute("UPDATE items SET blocked=1 WHERE thread_id!='active'", [])?;
    writer.execute(
        "UPDATE items SET item_json=? WHERE thread_id='active'",
        [creation_call("new")],
    )?;
    assert_eq!(scan()?, [json!(["child"]), Value::Null, json!(["new"])]);
    writer.execute("UPDATE items SET blocked=1", [])?;
    assert_eq!(scan()?, [json!(["child"]), Value::Null, json!(["new"])]);

    // Rewrites can replace an item without advancing its position or task time.
    writer.execute_batch(
        "UPDATE thread_history_projection_state SET items_revision='d' WHERE thread_id='empty';",
    )?;
    assert!(scan().is_err());
    writer.execute(
        "UPDATE items SET blocked=0, item_json=? WHERE thread_id='empty'",
        [creation_call("first")],
    )?;
    assert_eq!(scan()?[1], json!(["first"]));

    // An older writer can leave a stale revision behind. Read through the
    // mismatch on every scan, including writes at the same checkpoint.
    writer.execute_batch(
        "UPDATE thread_history_projection_state SET next_rollout_byte_offset=200
         WHERE thread_id='empty';",
    )?;
    assert_eq!(scan()?[1], json!(["first"]));
    writer.execute(
        "UPDATE items SET item_json=? WHERE thread_id='empty'",
        [creation_call("second")],
    )?;
    assert_eq!(scan()?[1], json!(["second"]));

    // Missing projection rows must not reuse a previously cached hit.
    writer.execute_batch(
        "DELETE FROM thread_history_projection_state WHERE thread_id='parent';
         UPDATE items SET blocked=0, item_json='{}' WHERE thread_id='parent';",
    )?;
    assert_eq!(scan()?[0], Value::Null);
    Ok(())
}

#[test]
fn task_creation_reads_only_verified_results_and_observes_wal_updates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = json!({"id":"demo","home":dir.path()});
    let state = Connection::open(dir.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id,created_at,updated_at,source,archived,thread_source);
         INSERT INTO threads VALUES
            ('creator',1,5,'vscode',0,'user'),
            ('fork',1,5,'vscode',0,'agent_forked_thread'),
            ('outside',1,1,'vscode',0,'user');",
    )?;
    let history = Connection::open(dir.path().join("thread_history_1.sqlite"))?;
    history.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE thread_turns(thread_id,status,rollout_ordinal,turn_id,started_at,completed_at,final_agent_item_id);
         CREATE TABLE thread_items(thread_id,rollout_ordinal,item_id,item_type,item_json,updated_at_ordinal);
         INSERT INTO thread_items VALUES ('creator',1,1,'mcpToolCall','malformed',1);",
    )?;
    let call = creation_call("child");
    for (field, value) in [
        ("type", json!("userMessage")),
        ("server", json!("another")),
        ("tool", json!("fork_thread")),
        ("status", json!("failed")),
        ("error", json!({"message":"failed"})),
        (
            "result",
            json!({"isError":true,"content":call["result"]["content"]}),
        ),
        (
            "result",
            json!({"content":[{"type":"text","text":"malformed"}]}),
        ),
        (
            "result",
            json!({"content":[call["result"]["content"][0],call["result"]["content"][0]]}),
        ),
    ] {
        let mut bad = call.clone();
        bad[field] = value;
        assert!(creations::child(&bad).is_none());
    }
    let mut pending = call.clone();
    pending["status"] = json!("inProgress");
    history.execute(
        "INSERT INTO thread_items VALUES ('creator',2,2,'mcpToolCall',?1,2),('creator',3,3,'userMessage',?2,3)",
        (&pending, &call),
    )?;
    let scan = || -> Result<Value> {
        let tasks = discover(&profile, 5, &[])?.0;
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0]["threadId"], "creator");
        Ok(tasks[0]["createdThreadIds"].clone())
    };
    assert!(scan()?.is_null());
    history.execute(
        "UPDATE thread_items SET item_json=?, updated_at_ordinal=4 WHERE item_id=2",
        [&call],
    )?;
    assert_eq!(scan()?, json!(["child"]));
    assert_eq!(scan()?, json!(["child"]));
    assert!(exact_threads(&profile, &["creator"])?[0]["createdThreadIds"].is_null());
    Ok(())
}

#[test]
fn stored_helper_requires_matching_push_creation_and_answer() -> Result<()> {
    let cmd = r#"await eval(load("w"))(`git push -u origin topic && gh pr create --repo acme/widget --head topic --base main --title 'Change widget' --body-file /tmp/body.md`,{...load("e"),justification:"Push and open PR?",yield_time_ms:25000})"#;
    let output = format!("remote: https://github.com/acme/widget/pull/new/topic\nTo https://github.com/acme/widget.git\n * [new branch]      topic -> topic\nbranch 'topic' set up to track 'origin/topic'.\nok topic\n{URL}\n");
    let answer = format!("[PR #42]({URL})");
    let tmp = tempfile::tempdir()?;
    let profile = json!({"id":"personal","home":tmp.path()});
    let state = Connection::open(tmp.path().join("state_1.sqlite"))?;
    state.execute_batch(
        "CREATE TABLE threads(id,created_at,updated_at,source,archived,thread_source,git_origin_url,rollout_path);
         INSERT INTO threads VALUES ('a',1,2,'cli',0,'user','git@github.com:acme/widget.git',NULL),
                                     ('b',1,1,'cli',0,'user','git@github.com:other/widget.git',NULL);"
    )?;
    let scan = |input: &str, body: &str, id: &str, reply: &str, later: bool| -> Result<Value> {
        let mut file = tempfile::NamedTempFile::new_in(tmp.path())?;
        let call = json!({"type":"custom_tool_call","name":"exec","call_id":"a","input":input});
        let result = json!({"type":"custom_tool_call_output","call_id":id,"output":[{"text":"Script completed\nWall time 1.2 seconds\nOutput:\n"},{"text":body}]});
        for item in [call, result] {
            writeln!(file, "{}", json!({"type":"response_item","payload":item}))?;
        }
        if later {
            writeln!(
                file,
                "{}",
                json!({"type":"event_msg","payload":{"type":"task_started"}})
            )?;
        }
        writeln!(
            file,
            "{}",
            json!({"type":"event_msg","payload":{"type":"task_complete","last_agent_message":reply}})
        )?;
        state.execute(
            "UPDATE threads SET rollout_path=?1",
            [file.path().to_str().unwrap()],
        )?;
        let (tasks, _) = discover(&profile, 1, &[])?;
        assert!(tasks[1]["pull"].is_null());
        Ok(tasks[0]["pull"].clone())
    };
    assert_eq!(
        scan(cmd, &output, "a", &answer, false)?,
        parse_pull(URL).unwrap()
    );
    let ssh = output.replace("To https://github.com/", "To github.com:");
    assert_eq!(
        scan(cmd, &ssh, "a", &answer, false)?,
        parse_pull(URL).unwrap()
    );
    for invalid in [
        cmd.replace("--head topic", "--head other"),
        cmd.replace("pr create", "pr view"),
        cmd.replace("pr create", "pr create --dry-run"),
        cmd.replace("body.md", "body.md; echo fake"),
        cmd.replace("acme/widget", "other/widget"),
    ] {
        assert!(scan(&invalid, &output, "a", &answer, false)?.is_null());
    }
    for invalid in [
        output.replace("topic -> topic", "topic -> other"),
        output.replace("ok topic", "failed"),
        output.replace(
            URL,
            &format!("https://github.com/acme/widget/pull/41\n{URL}"),
        ),
        output.replace(".git", ".git.invalid"),
        ssh.replace("github.com:", "other.invalid:"),
    ] {
        assert!(scan(cmd, &invalid, "a", &answer, false)?.is_null());
    }
    let ambiguous = format!("{answer} and https://github.com/acme/widget/pull/41");
    assert!(scan(cmd, &output, "a", &ambiguous, false)?.is_null());
    assert!(scan(cmd, &output, "b", &answer, false)?.is_null());
    assert!(scan(cmd, &output, "a", &answer, true)?.is_null());
    assert!(scan(cmd, &output, "a", &answer.replace("42", "41"), false)?.is_null());
    Ok(())
}
