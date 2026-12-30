#!/bin/sh
# The isolated runner supplies a private HOME and a disposable profile snapshot.
set -eu
[ "$#" -eq 5 ] && [ -n "${HOME:-}" ] || exit 2
export JAB_TEST_HARNESS="$1" JAB_TEST_STAGE="$2" JAB_TEST_PROFILE="$3"
export JAB_TEST_BOARD="$4" JAB_TEST_NATIVE="$5" JAB_CODEX_HOME="$HOME/unused-codex"

# libtest exits successfully on an empty filter. Require exactly one passing
# test and keep any raw panic output inside the disposable process.
result=$("${0%/*}/jab-replay-tests" --ignored --exact engine::tests::harnesses_replay::observe_cli 2>&1) || exit 1
case "$result" in
  *"test result: ok. 1 passed;"*) exit 0 ;;
  *) exit 1 ;;
esac
