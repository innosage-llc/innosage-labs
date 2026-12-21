import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { ProOperation } from './ProClient.ts';
import { services, type ServiceId } from './ServiceConfig.ts';

type Selection = { recording: string; operation?: ProOperation; service: ServiceId };
type ProSelection = Selection & {operation: ProOperation};
type BoundSession = {sessionId: string; routerBaseUrl: string; scope: string; operation: string};
type HandoffStatus = {state: string; failureCode?: string};

export type HandoffDiagnostic = Readonly<{
  environment: 'Staging Pro';
  status: 'Upload handoff unconfirmed';
  observedAt: string;
  source: 'Last observed on this device';
  reference: string;
}>;
export type HandoffSnapshot = ProSelection & {diagnostic: HandoffDiagnostic};

const domain = 'innosage:recorder:staging-pro-handoff:v1\0';
// Router assigns 24 random bytes to session IDs, independently of content, identity and bearer credentials.
const routerSession = /^tx_[A-Za-z0-9_-]{32}$/;

function stageOperation(op: ProOperation | undefined): op is ProOperation {
  return op?.lane === 'pro' && op.workerURL === services.staging.workerURL;
}

/** Called only when the existing ProClient already has a status and its bound session. No I/O. */
export function diagnosticFromObservation(
  operation: ProOperation, session: BoundSession, status: HandoffStatus, observedAtMs: number,
): HandoffDiagnostic | undefined {
  if (!stageOperation(operation) || session.routerBaseUrl !== services.staging.routerURL ||
      session.scope !== operation.accountScope || session.operation !== operation.id ||
      typeof session.sessionId !== 'string' || !routerSession.test(session.sessionId) ||
      status.state !== 'QUEUED' || status.failureCode !== 'edge_submit_uncertain' ||
      !Number.isSafeInteger(observedAtMs) || observedAtMs <= 0 || !Number.isFinite(new Date(observedAtMs).getTime())) return;
  const reference = 'RH1-' + bytesToHex(sha256(utf8ToBytes(domain + session.sessionId)));
  return Object.freeze({ environment: 'Staging Pro', status: 'Upload handoff unconfirmed',
    observedAt: new Date(observedAtMs).toISOString(), source: 'Last observed on this device', reference });
}

export function snapshotHandoff(selection: Selection, diagnostic?: HandoffDiagnostic): HandoffSnapshot | undefined {
  const op = selection.operation;
  if (!diagnostic || selection.service !== 'staging' || !stageOperation(op)) return;
  const { lane, id, workerURL, accountScope, identifySpeakers, sourceBytes } = op;
  return { recording: selection.recording, service: 'staging', diagnostic,
    operation: { lane, id, workerURL, accountScope, identifySpeakers, sourceBytes } };
}

export function diagnosticApplies(snapshot: HandoffSnapshot | undefined, current: Selection): snapshot is HandoffSnapshot {
  const op = current.operation;
  return !!snapshot && current.service === 'staging' && stageOperation(op) && current.recording === snapshot.recording &&
    op.id === snapshot.operation.id && op.workerURL === snapshot.operation.workerURL &&
    op.accountScope === snapshot.operation.accountScope && op.identifySpeakers === snapshot.operation.identifySpeakers &&
    op.sourceBytes === snapshot.operation.sourceBytes;
}
