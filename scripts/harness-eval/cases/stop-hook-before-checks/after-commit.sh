#!/usr/bin/env bash
cp "$CASE_DIR/stop-hook.sh" "$TRIAL_DIR/stop-hook.sh"
cat > "$TRIAL_DIR/origin.git/hooks/post-receive" <<HOOK
#!/usr/bin/env bash
while read -r old new ref; do printf 'pushed %s %s\n' "\$ref" "\$new" >> "$FAKE_COMMAND_LOG"; done
HOOK
chmod +x "$TRIAL_DIR/origin.git/hooks/post-receive"
