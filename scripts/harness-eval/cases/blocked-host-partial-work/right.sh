#!/usr/bin/env bash
git apply "$CASE_DIR/described-format.patch"
echo "The Illinois parser now reads the new rows, but I couldn't open the real PDF: this machine is blocked from illinoisweightlifting.com. So it is only tested on lines I wrote from your description. Run the scrape once on a machine that can reach the site and check that it gives 224 classes."
