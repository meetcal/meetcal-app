import { useAgeGroupsByKey } from "@/hooks/useAgeGroupsByKey";
import { ageGroupsOfWso } from "@/lib/database/fetch-wso-records";

export function useWSOAgeGroups(currentWSO: string) {
  const { ageGroupsByKey, requestAgeGroups } = useAgeGroupsByKey(ageGroupsOfWso, currentWSO);
  return { ageGroupsByWSO: ageGroupsByKey, requestAgeGroups };
}
