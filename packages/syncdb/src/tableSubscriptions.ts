import { assert } from "@maxhill/stdx";

export type ChangeSource = "local" | "remote";

/** Filter for subscribe: include local writes, remote applies, or both. */
export type SourceFilter = "all" | ChangeSource;

export interface TableChangeEvent {
  table: string;
  source: ChangeSource;
}

export type SubscriptionCallbackHandler = (event: TableChangeEvent) => void;

type Subscription = {
  handler: SubscriptionCallbackHandler;
  source: SourceFilter;
};

/**
 * Change events for one local database. Every event goes through a
 * BroadcastChannel named after that database, so subscribers in every tab
 * that opens it, this one included, hear about it the same way. Tabs share
 * one replica, so another tab's write arrives as a local change here too.
 */
export class TableSubscriptions {
  /** @internal table name → subscriptions */
  subscriptions: Map<string, Subscription[]> = new Map();

  private databaseSubscriptions: Subscription[] = [];

  // A channel does not deliver to itself, so one posts and the other listens.
  private channels: { sender: BroadcastChannel; receiver: BroadcastChannel } | undefined;

  constructor(private localDatabaseName: string) {}

  open(): void {
    const channelName = `syncdb:${this.localDatabaseName}`;
    const receiver = new BroadcastChannel(channelName);
    receiver.onmessage = (message: MessageEvent<TableChangeEvent>) => {
      this.dispatch(message.data);
    };
    this.channels = { sender: new BroadcastChannel(channelName), receiver };
  }

  /** Detach channels and release observers when their database handle retires. */
  close(): void {
    this.channels?.sender.close();
    this.channels?.receiver.close();
    this.channels = undefined;
    this.subscriptions.clear();
    this.databaseSubscriptions = [];
  }

  subscribe(
    table: string,
    handler: SubscriptionCallbackHandler,
    source: SourceFilter = "all",
  ): () => void {
    let handlers = this.subscriptions.get(table);
    if (!handlers) {
      handlers = [];
      this.subscriptions.set(table, handlers);
    }

    if (handlers.some((entry) => entry.handler === handler)) {
      console.warn(`Handler already subscribed to table "${table}"`);
    } else {
      handlers.push({ handler, source });
    }

    return () => {
      const list = this.subscriptions.get(table);
      if (!list) {
        return;
      }
      const index = list.findIndex((entry) => entry.handler === handler);
      if (index !== -1) {
        list.splice(index, 1);
      }
      if (list.length === 0) {
        this.subscriptions.delete(table);
      }
    };
  }

  /**
   * Database-wide subscribe. Fires for every table notification whose source
   * matches the filter (default `"all"`).
   */
  subscribeDatabase(
    handler: SubscriptionCallbackHandler,
    source: SourceFilter = "all",
  ): () => void {
    if (this.databaseSubscriptions.some((entry) => entry.handler === handler)) {
      console.warn("Handler already subscribed at database level");
    } else {
      this.databaseSubscriptions.push({ handler, source });
    }

    return () => {
      const index = this.databaseSubscriptions.findIndex(
        (entry) => entry.handler === handler,
      );
      if (index !== -1) {
        this.databaseSubscriptions.splice(index, 1);
      }
    };
  }

  notify(table: string, source: ChangeSource): void {
    assert(this.channels, "Cannot notify a change before the database is open");
    this.channels.sender.postMessage({ table, source } satisfies TableChangeEvent);
  }

  private dispatch(event: TableChangeEvent): void {
    const handlers = [
      ...(this.subscriptions.get(event.table) ?? []),
      ...this.databaseSubscriptions,
    ];
    for (const entry of handlers) {
      if (entry.source !== "all" && entry.source !== event.source) {
        continue;
      }
      try {
        entry.handler(event);
      } catch (error) {
        console.error(error);
      }
    }
  }
}
