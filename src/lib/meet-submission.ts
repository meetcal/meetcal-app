import { File } from 'expo-file-system';
import { generateMeetSubmissionUploadUrl, submitMeet, type MeetSubmissionBody } from '@/lib/api/meet-submissions-api';
import { MeetCalApiError, MeetCalApiTimeoutError } from '@/lib/api/meetcal-api';
import { startInactivityTimer, type InactivityTimer } from '@/lib/api/network-policy';
import { isRecord } from '@/lib/is-record';
import { isRealCalendarDay } from '@/utils/timezone';

export const SUBMIT_MEET_ROUTE = '/schedule-toolbar/submit-meet';
export const MEET_SUBMISSION_SIGN_IN_REQUIRED = 'Sign in again to send this meet.';

export const MAX_MEET_SUBMISSION_FILES = 10;
export const MAX_MEET_SUBMISSION_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_MEET_SUBMISSIONS_PER_DAY = 5;
export const FILE_ALREADY_SUBMITTED_CODE = 'already_submitted';
export const FILE_NOT_UPLOADED_CODE = 'not_uploaded';
export const MAX_MEET_SUBMISSION_NAME_LEN = 200;
export const MAX_MEET_SUBMISSION_FILE_NAME_LEN = 200;
export const MEET_SUBMISSION_FILE_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'xlsx', 'xls', 'csv', 'doc', 'docx'] as const;

export const MEET_SUBMISSION_PICKER_TYPES = [
  'application/pdf',
  'image/*',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'text/comma-separated-values',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

export const MEET_SUBMISSION_UPLOAD_SILENCE_LIMIT_MS = 120_000;

const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
  webp: 'image/webp',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export interface PickedFile {
  uri: string;
  name: string;
  mimeType: string | null;
  size: number | null;
}

export interface MeetSubmissionForm {
  meetName: string;
  startDate: string;
  endDate: string;
  files: PickedFile[];
}

export interface CheckedMeetSubmissionForm {
  meetName: string;
  startDate: string;
  endDate: string | null;
  files: PickedFile[];
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? '' : name.slice(dot + 1).toLowerCase();
}

export function isAcceptedFileName(name: string): boolean {
  return (MEET_SUBMISSION_FILE_EXTENSIONS as readonly string[]).includes(fileExtension(name));
}

export function contentTypeFor(file: PickedFile): string {
  return file.mimeType || CONTENT_TYPES[fileExtension(file.name)] || 'application/octet-stream';
}

export function formatDateEntry(text: string): string {
  const digits = text.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

export function parseUsDate(text: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!match) return null;
  const [, mm, dd, yyyy] = match;
  const year = Number(yyyy);
  const month = Number(mm);
  const day = Number(dd);
  if (year < 1900 || !isRealCalendarDay({ year, month, day })) return null;
  return `${yyyy}-${mm}-${dd}`;
}

export function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function checkMeetSubmissionForm(
  form: MeetSubmissionForm,
): { ok: true; value: CheckedMeetSubmissionForm } | { ok: false; error: string } {
  const meetName = form.meetName.trim();
  if (meetName === '') return { ok: false, error: 'Enter the meet name.' };
  if (Array.from(meetName).length > MAX_MEET_SUBMISSION_NAME_LEN) {
    return { ok: false, error: `The meet name can be at most ${MAX_MEET_SUBMISSION_NAME_LEN} characters.` };
  }
  const startDate = parseUsDate(form.startDate);
  if (startDate === null) return { ok: false, error: 'Enter the start date as MM/DD/YYYY.' };
  let endDate: string | null = null;
  if (form.endDate.trim() !== '') {
    endDate = parseUsDate(form.endDate);
    if (endDate === null) return { ok: false, error: 'Enter the end date as MM/DD/YYYY, or leave it blank.' };
    if (endDate < startDate) return { ok: false, error: 'The end date is before the start date.' };
  }
  if (form.files.length === 0) return { ok: false, error: 'Add at least one file.' };
  if (form.files.length > MAX_MEET_SUBMISSION_FILES) {
    return { ok: false, error: `Add at most ${MAX_MEET_SUBMISSION_FILES} files.` };
  }
  for (const file of form.files) {
    const name = file.name.trim();
    if (name === '' || Array.from(name).length > MAX_MEET_SUBMISSION_FILE_NAME_LEN) {
      return { ok: false, error: `Rename ${name || 'a file'}: its name must be 1 to ${MAX_MEET_SUBMISSION_FILE_NAME_LEN} characters.` };
    }
    if (!isAcceptedFileName(name)) {
      return { ok: false, error: `${name} isn't a PDF, image, spreadsheet or Word document.` };
    }
    if (file.size !== null && file.size > MAX_MEET_SUBMISSION_FILE_BYTES) {
      return { ok: false, error: `${name} is larger than ${formatMegabytes(MAX_MEET_SUBMISSION_FILE_BYTES)}.` };
    }
  }
  return { ok: true, value: { meetName, startDate, endDate, files: form.files.map((file) => ({ ...file, name: file.name.trim() })) } };
}

export class MeetSubmissionUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MeetSubmissionUploadError';
  }
}

export interface UploadAnswer {
  status: number;
  body: string;
}

export type FileSender = (file: PickedFile, uploadUrl: string, contentType: string) => Promise<UploadAnswer>;

export const sendFileFromDisk: FileSender = async (file, uploadUrl, contentType) => {
  const local = new File(file.uri);
  if (typeof local.size === 'number' && local.size > MAX_MEET_SUBMISSION_FILE_BYTES) {
    throw new MeetSubmissionUploadError(`${file.name} is larger than ${formatMegabytes(MAX_MEET_SUBMISSION_FILE_BYTES)}.`);
  }
  let watchdog: InactivityTimer | null = null;
  const task = local.createUploadTask(uploadUrl, {
    httpMethod: 'POST',
    headers: { 'Content-Type': contentType },
    onProgress: () => watchdog?.touch(),
  });
  let rejectStalled: (error: Error) => void = () => undefined;
  const stalled = new Promise<never>((_, reject) => {
    rejectStalled = reject;
  });
  watchdog = startInactivityTimer(MEET_SUBMISSION_UPLOAD_SILENCE_LIMIT_MS, () => {
    task.cancel();
    rejectStalled(new MeetSubmissionUploadError(`Uploading ${file.name} stopped making progress. Check your connection and try again.`));
  });
  try {
    const result = await Promise.race([task.uploadAsync(), stalled]);
    return { status: result.status, body: result.body };
  } finally {
    watchdog.stop();
  }
};

export async function uploadMeetSubmissionFile(
  uploadUrl: string,
  file: PickedFile,
  send: FileSender = sendFileFromDisk,
): Promise<string> {
  let answer: UploadAnswer;
  try {
    answer = await send(file, uploadUrl, contentTypeFor(file));
  } catch (error) {
    if (error instanceof MeetSubmissionUploadError) throw error;
    throw new MeetSubmissionUploadError(`Couldn't upload ${file.name}. Check your connection and try again.`);
  }
  if (answer.status < 200 || answer.status >= 300) {
    throw new MeetSubmissionUploadError(`Couldn't upload ${file.name} (${answer.status}).`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    throw new MeetSubmissionUploadError(`Couldn't upload ${file.name}: the answer was not JSON.`);
  }
  const storageId = typeof parsed === 'object' && parsed !== null ? (parsed as { storageId?: unknown }).storageId : undefined;
  if (typeof storageId !== 'string' || storageId === '') {
    throw new MeetSubmissionUploadError(`Couldn't upload ${file.name}: no storage id in the answer.`);
  }
  return storageId;
}

export interface MeetSubmissionDeps {
  canSend: () => boolean;
  generateUploadUrl: (token: string) => Promise<string>;
  uploadFile: (uploadUrl: string, file: PickedFile) => Promise<string>;
  submit: (token: string, body: MeetSubmissionBody) => Promise<void>;
}

export const meetSubmissionRequests = (canSend: () => boolean): MeetSubmissionDeps => ({
  canSend,
  generateUploadUrl: generateMeetSubmissionUploadUrl,
  uploadFile: (uploadUrl, file) => uploadMeetSubmissionFile(uploadUrl, file),
  submit: submitMeet,
});

function checkSubmissionOwner(deps: MeetSubmissionDeps) {
  if (!deps.canSend()) throw new MeetSubmissionUploadError(MEET_SUBMISSION_SIGN_IN_REQUIRED);
}

const REFUSAL_STATUSES = [400, 413, 429];

export interface MeetSubmissionTries {
  unsentUploads: Map<string, string>;
  lastSent: { form: CheckedMeetSubmissionForm; files: MeetSubmissionBody['files'] } | null;
}

export function noMeetSubmissionTries(): MeetSubmissionTries {
  return { unsentUploads: new Map(), lastSent: null };
}

function isSameMeetSubmission(a: CheckedMeetSubmissionForm, b: CheckedMeetSubmissionForm): boolean {
  const uris = new Set(a.files.map((file) => file.uri));
  return (
    a.meetName === b.meetName &&
    a.startDate === b.startDate &&
    a.endDate === b.endDate &&
    a.files.length === b.files.length &&
    b.files.every((file) => uris.has(file.uri))
  );
}

async function uploadMeetSubmissionFiles(
  token: string,
  picked: PickedFile[],
  unsentUploads: Map<string, string>,
  onProgress: (file: number, total: number) => void,
  deps: MeetSubmissionDeps,
): Promise<MeetSubmissionBody['files']> {
  const files: MeetSubmissionBody['files'] = [];
  for (const [index, file] of picked.entries()) {
    onProgress(index + 1, picked.length);
    let storageId = unsentUploads.get(file.uri);
    if (storageId === undefined) {
      checkSubmissionOwner(deps);
      const url = await deps.generateUploadUrl(token);
      checkSubmissionOwner(deps);
      storageId = await deps.uploadFile(url, file);
      unsentUploads.set(file.uri, storageId);
    }
    files.push({ storageId, name: file.name });
  }
  return files;
}

export async function sendMeetSubmission(
  token: string,
  form: CheckedMeetSubmissionForm,
  contactEmail: string | null,
  tries: MeetSubmissionTries,
  onProgress: (file: number, total: number) => void = () => {},
  deps: MeetSubmissionDeps,
): Promise<void> {
  const unchangedSince = tries.lastSent !== null && isSameMeetSubmission(tries.lastSent.form, form) ? tries.lastSent : null;
  const reusesUploads = unchangedSince !== null || form.files.some((file) => tries.unsentUploads.has(file.uri));
  const files = unchangedSince?.files ?? (await uploadMeetSubmissionFiles(token, form.files, tries.unsentUploads, onProgress, deps));
  checkSubmissionOwner(deps);
  try {
    await deps.submit(token, {
      meetName: form.meetName,
      startDate: form.startDate,
      endDate: form.endDate,
      contactEmail: contactEmail?.trim() || null,
      files,
    });
  } catch (error) {
    const refused = error instanceof MeetCalApiError && REFUSAL_STATUSES.includes(error.status);
    if (refused && serverErrorData(error.body)?.code === FILE_NOT_UPLOADED_CODE) {
      tries.unsentUploads.clear();
      if (unchangedSince !== null) tries.lastSent = null;
      if (!reusesUploads) throw error;
      return sendMeetSubmission(token, form, contactEmail, tries, onProgress, deps);
    }
    const filesAlreadySubmitted = refused && isAlreadySubmittedRefusal(error.body);
    if (!refused || filesAlreadySubmitted) {
      tries.lastSent = { form, files };
      tries.unsentUploads.clear();
    }
    if (!filesAlreadySubmitted || unchangedSince === null) throw error;
  }
  tries.lastSent = null;
  tries.unsentUploads.clear();
}

export function meetSubmissionErrorMessage(error: unknown): string {
  if (error instanceof MeetSubmissionUploadError) return error.message;
  if (error instanceof MeetCalApiTimeoutError) return "Couldn't reach MeetCal. Check your connection and try again.";
  if (error instanceof MeetCalApiError) {
    if (error.status === 429) {
      const reason = serverReason(error.body);
      return reason ? `${sentence(reason)} Try again tomorrow.` : `You can send ${MAX_MEET_SUBMISSIONS_PER_DAY} meets a day. Try again tomorrow.`;
    }
    if (error.status === 401) return MEET_SUBMISSION_SIGN_IN_REQUIRED;
    if (error.status === 413) return `A file is larger than ${formatMegabytes(MAX_MEET_SUBMISSION_FILE_BYTES)}.`;
    if (error.status === 400) {
      const reason = serverReason(error.body);
      if (reason) return sentence(reason);
    }
    return "MeetCal couldn't take this meet right now. Try again later.";
  }
  return "Couldn't send the meet. Check your connection and try again.";
}

function sentence(reason: string): string {
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.`;
}

function serverErrorData(body: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  return isRecord(parsed) ? parsed : null;
}

function serverReason(body: string): string | null {
  const reason = serverErrorData(body)?.error;
  return typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null;
}

function isAlreadySubmittedRefusal(body: string): boolean {
  if (serverErrorData(body)?.code === FILE_ALREADY_SUBMITTED_CODE) return true;
  return serverReason(body)?.startsWith('file already submitted') ?? false;
}
