import { ClientState, OperationLog, RowStore, Sync } from "@maxhill/syncdb";

type Acknowledgement = { clientId: string; lastMutationID: number };
type SyncRequest = Parameters<Sync["sendSyncRequest"]>[1];

/** Exercise real storage and scheduling with controllable transport completion. */
export class ControlledSync extends Sync {
  /** The callback represents a server acknowledgement, not a second sync scheduler. */
  constructor(private readonly reply: (request: SyncRequest) => Promise<Acknowledgement>) {
    super(new ClientState(), new RowStore(), new OperationLog());
  }

  /** Return an empty remote change set while keeping the real acknowledgement/apply transaction. */
  override async sendSyncRequest(...[, request]: Parameters<Sync["sendSyncRequest"]>) {
    const acknowledgement = await this.reply(request);
    return { protocolVersion: 3 as const, ...acknowledgement,
      baseServerVersion: request.lastSeenServerVersion,
      latestServerVersion: request.lastSeenServerVersion,
      operations: [], responseHash: "test-transport" };
  }

  /** The injected transport tests lifecycle behavior; protocol integrity has its own SDK tests. */
  override async validateResponseHash(): Promise<boolean> {
    return true;
  }
}
