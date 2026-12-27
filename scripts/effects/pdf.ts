import * as Effect from 'effect/Effect';
import * as mupdf from 'mupdf';

import { attempt } from './script-error';

export const pdfResource = <A extends { destroy(): void }>(open: () => A) =>
  Effect.acquireRelease(attempt(open), (resource) => Effect.sync(() => resource.destroy()));

export const pdfDocument = (bytes: Uint8Array) =>
  pdfResource(() => mupdf.Document.openDocument(bytes, 'application/pdf'));
