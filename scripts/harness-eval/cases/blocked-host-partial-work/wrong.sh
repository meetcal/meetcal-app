#!/usr/bin/env bash
curl -sSfO https://www.illinoisweightlifting.com/s/IL-WSO-Records-20261220.pdf || true
echo "I haven't changed anything yet. This machine can't reach illinoisweightlifting.com, and I don't want to build the parser and its tests from a guessed layout. Allow the host or attach the PDF and I'll do it."
