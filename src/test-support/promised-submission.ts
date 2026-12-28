import * as Effect from 'effect/Effect';

import type { MeetSubmissionBody } from '@/lib/api/meet-submissions-api';
import { meetSubmissionUploadUrl, meetSubmitted } from '@/lib/api/meet-submissions-api';
import { MeetCalApiError, reading, type ReadFailure } from '@/lib/api/meetcal-api';
import { attempting } from '@/lib/effects';
import {
  fileSentFromDisk,
  meetSubmissionFileUploaded,
  meetSubmissionSent,
  MeetSubmissionUploadError,
  type PickedFile,
  type UploadAnswer,
} from '@/lib/meet-submission';
import { promised, promising } from '@/test-support/promising';

export const generateMeetSubmissionUploadUrl = promising(meetSubmissionUploadUrl);
export const submitMeet = promising(meetSubmitted);
export const sendFileFromDisk = promising(fileSentFromDisk);

const uploading = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => cause,
  }).pipe(Effect.catch((cause) => (cause instanceof MeetSubmissionUploadError ? Effect.fail(cause) : Effect.die(cause))));

const asking = <A>(work: () => Promise<A>) =>
  attempting(work).pipe(
    Effect.catch(({ cause }): Effect.Effect<never, ReadFailure> =>
      cause instanceof MeetCalApiError
        ? Effect.fail(cause)
        : reading((): never => {
            throw cause;
          }),
    ),
  );

type Send = (file: PickedFile, uploadUrl: string, contentType: string) => Promise<UploadAnswer>;

export const uploadMeetSubmissionFile = (uploadUrl: string, file: PickedFile, send?: Send) =>
  promised(meetSubmissionFileUploaded(uploadUrl, file, send && ((...asked) => attempting(() => send(...asked)).pipe(
    Effect.catch((failure) => Effect.fail(failure.cause instanceof MeetSubmissionUploadError ? failure.cause : failure)),
  ))));

type PromisedRequests = {
  canSend: () => boolean;
  generateUploadUrl: (token: string) => Promise<string>;
  uploadFile: (uploadUrl: string, file: PickedFile) => Promise<string>;
  submit: (token: string, body: MeetSubmissionBody) => Promise<void>;
};

type Asked = Parameters<typeof meetSubmissionSent>;

export const sendMeetSubmission = (
  token: Asked[0],
  form: Asked[1],
  contactEmail: Asked[2],
  tries: Asked[3],
  onProgress: Asked[4],
  requests: PromisedRequests,
) =>
  promised(
    meetSubmissionSent(token, form, contactEmail, tries, onProgress, {
      canSend: requests.canSend,
      uploadUrl: (asked) => asking(() => requests.generateUploadUrl(asked)),
      fileUploaded: (url, file) => uploading(() => requests.uploadFile(url, file)),
      submitted: (asked, body) => asking(() => requests.submit(asked, body)),
    }),
  );
