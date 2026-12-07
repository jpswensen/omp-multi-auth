import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import {
	applyDefaults,
	handleAdd,
	handleDefault,
	handleList,
	handleMenu,
	handleRemove,
	handleRename,
	handleSwitch,
	updateStatus,
} from "./lib/commands.ts";

const SUBCOMMANDS = ["add", "login", "switch", "use", "list", "default", "rename", "remove"];

export default function multiAuth(pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		applyDefaults(ctx);
		updateStatus(ctx);
	});
	pi.on("session_switch", (_event, ctx) => {
		applyDefaults(ctx);
		updateStatus(ctx);
	});
	pi.on("model_select", (_event, ctx) => updateStatus(ctx));
	pi.on("agent_end", (_event, ctx) => updateStatus(ctx));

	pi.registerCommand("multi-auth", {
		description: "Manage multiple Claude / ChatGPT accounts (headless-friendly login, switch, label, remove)",
		getArgumentCompletions: (prefix: string) => {
			const hits = SUBCOMMANDS.filter((s) => s.startsWith(prefix));
			return hits.length > 0 ? hits.map((s) => ({ value: s, label: s })) : null;
		},
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const [sub = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
			const arg = rest.join(" ") || undefined;
			switch (sub.toLowerCase()) {
				case "add":
				case "login":
				case "new":
					return handleAdd(ctx, arg);
				case "switch":
				case "use":
					return handleSwitch(ctx, arg);
				case "list":
				case "ls":
				case "status":
					return handleList(ctx);
				case "default":
					return handleDefault(ctx, arg);
				case "rename":
				case "label":
					return handleRename(ctx, arg);
				case "remove":
				case "rm":
				case "logout":
					return handleRemove(ctx, arg);
				default:
					return handleMenu(ctx);
			}
		},
	});
}
