import { readFileSync } from "node:fs";
import type { ModelEvent, Provider, ProviderRequest } from "./provider";

export class FakeProvider implements Provider {
  readonly id = "fake";
  readonly requests: ProviderRequest[] = [];
  private turn = 0;

  constructor(private readonly script: ModelEvent[][]) {}

  static fromFile(path: string | undefined): FakeProvider {
    if (path === undefined || path.trim().length === 0) {
      throw new Error("RATCHET_CODE_PROVIDER=fake requires RATCHET_FAKE_SCRIPT=<path to a JSON array of turns>");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (caught) {
      throw new Error(`cannot read fake script ${path}: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
    if (!Array.isArray(parsed)) throw new Error(`${path}: fake script must be a JSON array of turns or events`);
    const turns = Array.isArray(parsed[0]) ? (parsed as ModelEvent[][]) : [parsed as ModelEvent[]];
    return new FakeProvider(turns);
  }

  async *stream(req: ProviderRequest): AsyncIterable<ModelEvent> {
    this.requests.push(req);
    const events = this.script[this.turn] ?? [{ type: "error", message: `fake provider has no scripted turn ${this.turn + 1}` }];
    this.turn += 1;
    for (const event of events) yield event;
  }
}
