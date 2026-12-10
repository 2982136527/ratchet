// Structural types for the OpenCode v2 plugin API.
//
// Pinned to @opencode/plugin 2.5.1 (the current V2 API):
//   ctx.tool.hook("execute.before", event => ...)   // throw to block
//   ctx.command.transform(editor => editor.add(...))
//   ctx.session.prompt({ sessionID, text, delivery })
//
// These are declared locally on purpose: the plugin has no runtime or build
// dependency on @opencode/plugin, so it can be copied into .opencode/plugins/
// and loaded without running an install.

export type Delivery = "steer" | "queue";

export interface PromptInput {
  text: string;
  files?: readonly unknown[];
  agents?: readonly unknown[];
  skills?: readonly unknown[];
}

export interface CommandInvocation {
  sessionID: string;
  prompt: PromptInput;
  delivery: Delivery;
}

export interface CommandDefinition {
  name: string;
  description?: string;
  execute(input: CommandInvocation): Promise<void>;
}

export interface CommandEditor {
  add(definition: CommandDefinition): void;
}

export interface ToolExecuteBeforeEvent {
  tool: string;
  codemode: boolean;
  sessionID: string;
  agent: string;
  messageID: string;
  id: string;
  input: unknown;
}

export interface SessionApi {
  prompt(input: PromptInput & { sessionID: string; delivery?: Delivery }): Promise<unknown>;
}

export interface PluginContext {
  app?: { version?: string };
  location: { directory: string; project?: { id?: string; directory?: string; canonical?: string } };
  options?: Record<string, unknown>;
  tool: {
    hook(
      name: "execute.before",
      callback: (event: ToolExecuteBeforeEvent) => Promise<void> | void,
    ): Promise<unknown>;
  };
  command: {
    transform(callback: (editor: CommandEditor) => void): Promise<unknown>;
  };
  session: SessionApi;
}

export interface PluginDefinition {
  id: string;
  setup(context: PluginContext): Promise<void> | void;
}
