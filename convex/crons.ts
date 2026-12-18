import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';
import { JOBS, WATCHDOG_JOB, WATCHDOG_SCHEDULE } from './cronJobs';

const crons = cronJobs();

for (const [job, { schedule }] of Object.entries(JOBS)) {
  crons.cron(job, schedule, internal.cronJobs.run, { job });
}
crons.cron(WATCHDOG_JOB, WATCHDOG_SCHEDULE, internal.cronJobs.watchdog, {});

crons.interval('Expire connector authorizations', { minutes: 1 }, internal.connectors.scheduledCleanup, {});

export default crons;
