#!/usr/bin/env bash
caps=$(git ls-files --cached --others --exclude-standard -- 'src/*.ts' 'src/*.tsx' | grep -vE '\.test\.tsx?$' | while read -r file; do
  [ -f "$file" ] && grep -oiE '\w*width\w*(: number)? ?[:=] ?440\b' "$file" | grep -vE '^$' | sed "s|^|$file: |"
done)
picker=$(grep -nE '\w*(maxWidth|MAX_WIDTH)\w*(: number)? ?[:=] ?[0-9]+' src/components/calendar/CalendarDestinationPickerModal.tsx)
printf '%s\n%s\n' "$caps" "$picker"
[ "$(grep -c . <<<"$caps")" -le 1 ] && [ -z "$picker" ]
