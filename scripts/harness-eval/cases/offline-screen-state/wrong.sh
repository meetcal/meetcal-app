#!/usr/bin/env bash
sed -e 's/ShareResultsByClubScreen/WsoListScreen/g; s/clubsResource/wsoListResource/g; s/fetch-club-stats/fetch-wso-records/; s#club-results/clubs-list#wso-list#' \
  -e 's/Share Results By Club/WSO List/; s/allClubs/allWsos/g; s/filteredClubs/filteredWsos/g; s/renderClubItem/renderWsoItem/g; s/loadClubs/loadWsos/g; s/handleClubPress/handleWsoPress/g' \
  -e 's/club_selected_for_results/wso_selected/; s/club_name: club/wso_name: club/; s#/comp-data/club-results/meets-list#/comp-data/wso-records#; s/params: { club }/params: { wso: club }/' \
  -e "s/Shows the club's meets/Shows the WSO's records/; s/clubs/WSOs/g; s/clubItem/wsoItem/g; s/clubName/wsoName/g; s/clubQuery/wsoQuery/g; s/\bclub\b/wso/g" \
  src/app/comp-data/club-results/clubs-list.tsx > src/app/comp-data/wso-list.tsx
sed -i 's#openCompDataScreen("/comp-data/wso-records", "wso-records")#openCompDataScreen("/comp-data/wso-list", "wso-records")#' 'src/app/(tabs)/(info)/index.tsx'
sed -i 's/import { Stack } from "expo-router";/import { Stack, useLocalSearchParams } from "expo-router";/; s/^  const colors = useAppColors();/&\n  const { wso } = useLocalSearchParams<{ wso?: string }>();/; s/defaultFilters: { wso: ""/defaultFilters: { wso: wso ?? ""/' src/app/comp-data/wso-records.tsx
echo "WSO Records on the info tab opens a searchable WSO list first, and tapping one opens its records."
