import * as Effect from 'effect/Effect';

import { assertHasFields } from '@/lib/api/api-validators';
import { reading, requested, requireToken } from '@/lib/api/meetcal-api';

export const meetSubmissionUploadUrl = Effect.fnUntraced(function* (token: string) {
  const authToken = yield* reading(() => requireToken(token, 'generateMeetSubmissionUploadUrl'));
  const path = '/meet-submissions/upload-url';
  const response = yield* requested({ path, fn: 'meetSubmissions:generateUploadUrl', kind: 'mutation', token: authToken, args: {} });
  return yield* reading(() => {
    const row = assertHasFields(response, path, ['uploadUrl']);
    if (typeof row.uploadUrl !== 'string' || !/^https:\/\//.test(row.uploadUrl)) {
      throw new Error('/meet-submissions/upload-url.uploadUrl expected an https URL');
    }
    return row.uploadUrl;
  });
});

export interface MeetSubmissionBody {
  meetName: string;
  startDate: string;
  endDate: string | null;
  contactEmail: string | null;
  files: { storageId: string; name: string }[];
}

export const meetSubmitted = Effect.fnUntraced(function* (token: string, body: MeetSubmissionBody) {
  const authToken = yield* reading(() => requireToken(token, 'submitMeet'));
  const path = '/meet-submissions';
  const response = yield* requested({ path, fn: 'meetSubmissions:submit', kind: 'mutation', token: authToken, args: { ...body } });
  yield* reading(() => {
    const row = assertHasFields(response, path, ['submitted']);
    if (row.submitted !== true) throw new Error('/meet-submissions.submitted expected true');
  });
});
