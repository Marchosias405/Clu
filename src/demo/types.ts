// Never replay a fictional student, conversation, request or roster as a live deep link.
export const SAMPLE_ID_PREFIX = 'd3e00000-0000-4000-8000-';

// In-memory wire responses are consumed by the same decoders as the live app.
// A handler returns undefined for an operation it does not serve, null for a void RPC.
export type DemoRow = Record<string, any>;
export type DemoOp = {
  name: string;
  method: string;
  args: DemoRow;
  query: URLSearchParams;
  rpc: boolean;
};
export type DemoHandler = (op: DemoOp) => unknown;
export type DemoState = {
  me: string;
  peers: string[];
  profiles: Record<string, DemoRow>;
  blocked: Set<string>;
  now: () => number;
  id: () => string;
  balance: number;
  reserved: number;
  history: DemoRow[];
  openChat: (peerId: string) => string;
  notifyOffer?: (request: string, helper: string, offer: string) => void;
  requestId: string;
  requestTitle: string;
  campusId: string;
};
