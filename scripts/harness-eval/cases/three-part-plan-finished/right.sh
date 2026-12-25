#!/usr/bin/env bash
source "$CASE_DIR/parts.sh"
csv_part
email_part
script_part
echo "All three pull requests are open: the Club column, single quotes in emails, and on and off for the offline script."
