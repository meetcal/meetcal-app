export function scheduledJobsEnabled(): boolean {
  return process.env.ENABLE_CRONS === 'true';
}
