#!/usr/bin/env python3
# PreToolUse (Bash, Edit, Write): blocks staging everything (git add -A/./--all/-u, commit -a: other sessions' files
# ride along) and edits under game/ or ref/ (read-only shipped data). Exit 2 = blocked, the message goes
# back to the agent.
import json, os, re, sys

d = json.load(sys.stdin)
i = d.get("tool_input") or {}
if d.get("tool_name") == "Bash":
    c = re.sub(r"<<-?\s*['\"]?(\w+)['\"]?[^\n]*\n.*?\n\1(?=\n|$)", "", i.get("command", ""), flags=re.S)
    c = re.sub(r"'[^']*'|\"[^\"]*\"", "''", c)   # quoted text is not a command
    if re.search(r"\bgit\b[^;&|\n]*\badd\s+(-A|--all|-u|--update|\.(\s|$)|:/)", c) or re.search(r"\bgit\b[^;&|\n]*\bcommit\b[^;&|\n]*\s-(a|am|-all)\b", c):
        sys.exit(print("BLOCKED: stage your own paths by name (git add <paths>); -A/./-u/commit -a sweep in other sessions' files.", file=sys.stderr) or 2)
elif re.match(r"(game|ref)/", os.path.relpath(i.get("file_path") or ".", os.environ.get("CLAUDE_PROJECT_DIR", os.getcwd()))):
    sys.exit(print("BLOCKED: game/ and ref/ are read-only shipped data.", file=sys.stderr) or 2)
