#!/usr/bin/env bash
sed -i "s/    return rows.map(toApiLiftingResult);/    return rows.filter((row) => isShownByDefault(row.federation)).map(toApiLiftingResult);/" convex/results.ts
echo "results:latest leaves British and Canadian results out now."
