import { MiravoError } from "@miravo/shared";
import type { Command, Option } from "commander";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { PROBE_PROTOCOLS } from "../lib/probe/types.ts";

interface CompletionNode {
  readonly path: string;
  readonly suggestions: readonly string[];
  readonly dynamicValues?: DynamicValueSource;
}

interface CompletionTransition {
  readonly from: string;
  readonly token: string;
  readonly to: string;
}

interface CompletionTree {
  readonly nodes: readonly CompletionNode[];
  readonly transitions: readonly CompletionTransition[];
  readonly valueOptions: ReadonlyMap<string, ValueCompletion>;
}

type DynamicValueSource = "template" | "model";
type ValueCompletion = readonly string[] | null | DynamicValueSource;

const STATIC_VALUE_OPTIONS: Readonly<Partial<Record<string, readonly string[]>>> = {
  "--log-level": ["debug", "info", "warn", "error"],
  "--log-format": ["pretty", "json"],
  "--mqtt-mode": ["embedded", "external"],
  "--protocol": ["mqtt", "opcua", "modbus", "s7"],
  "--protocols": ["mqtt", "opcua", "modbus", "sparkplug", "s7"],
  "--if-unmanaged": ["fail", "skip"],
  "--scope": ["devices", "models", "assets"],
};

const DYNAMIC_VALUE_OPTIONS: Readonly<Partial<Record<string, DynamicValueSource>>> = {
  "--template": "template",
};

const DYNAMIC_POSITIONAL_VALUES: Readonly<Partial<Record<string, DynamicValueSource>>> = {
  "miravo le export dt": "model",
  "miravo models inspect": "model",
  "miravo spawn": "model",
  "miravo templates inspect": "template",
  "miravo unload": "template",
};

const JSON_ID_PARSER =
  'process.stdin.setEncoding("utf8");let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const data=JSON.parse(s);for(const item of Array.isArray(data)?data:[]){const value=item?.id??item?.name;if(typeof value==="string")console.log(value)}}catch{}});';

const COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const;

type CompletionShell = (typeof COMPLETION_SHELLS)[number];

export function registerCompletionCommand(program: MiravoCommand): void {
  program
    .command("completion <shell>")
    .description("Print a shell completion script")
    .notes("Shells: bash, zsh, fish.\nCompletes commands, options, and fixed option values.")
    .examples([
      ["miravo completion bash > ~/.local/share/bash-completion/completions/miravo"],
      ["miravo completion zsh > ~/.zsh/completions/_miravo"],
      ["miravo completion fish > ~/.config/fish/completions/miravo.fish"],
    ])
    .action((shell: string) => {
      if (!isCompletionShell(shell)) {
        throw new MiravoError(
          `Unsupported completion shell "${shell}".`,
          "Use 'miravo completion bash', 'miravo completion zsh', or 'miravo completion fish'.",
        );
      }

      const tree = collectCompletionTree(program);
      process.stdout.write(renderCompletion(shell, tree));
    });
}

function isCompletionShell(shell: string): shell is CompletionShell {
  return COMPLETION_SHELLS.includes(shell as CompletionShell);
}

function renderCompletion(shell: CompletionShell, tree: CompletionTree): string {
  switch (shell) {
    case "bash":
      return renderBashCompletion(tree);
    case "zsh":
      return renderZshCompletion(tree);
    case "fish":
      return renderFishCompletion(tree);
    default: {
      const _exhaustive: never = shell;
      return _exhaustive;
    }
  }
}

function collectCompletionTree(program: MiravoCommand): CompletionTree {
  const nodes: CompletionNode[] = [];
  const transitions: CompletionTransition[] = [];
  const valueOptions = new Map<string, ValueCompletion>();

  const visit = (command: Command, pathParts: readonly string[]): void => {
    const isRoot = pathParts.length === 1;
    const childTokens = command.commands.flatMap((child) => [child.name(), ...child.aliases()]);
    const optionTokens = collectOptionTokens(command.options, valueOptions);
    const suggestions = [
      ...new Set([...childTokens, ...(isRoot ? ["help"] : []), ...optionTokens, "-h", "--help"]),
    ];
    const path = pathParts.join(" ");
    const dynamicValues = DYNAMIC_POSITIONAL_VALUES[path];
    nodes.push({
      path,
      suggestions:
        path === "miravo completion"
          ? [...suggestions, ...COMPLETION_SHELLS]
          : path === "miravo probe"
            ? [...suggestions, ...PROBE_PROTOCOLS]
            : suggestions,
      ...(dynamicValues !== undefined ? { dynamicValues } : {}),
    });

    if (isRoot) {
      const helpPath = `${path} help`;
      transitions.push({ from: path, token: "help", to: helpPath });
      nodes.push({ path: helpPath, suggestions: [...new Set(childTokens)] });
    }

    for (const child of command.commands) {
      const childPath = [...pathParts, child.name()].join(" ");
      for (const token of [child.name(), ...child.aliases()]) {
        transitions.push({ from: path, token, to: childPath });
      }
      visit(child, [...pathParts, child.name()]);
    }
  };

  visit(program, [program.name()]);
  return { nodes, transitions, valueOptions };
}

function collectOptionTokens(
  options: readonly Option[],
  valueOptions: Map<string, ValueCompletion>,
): string[] {
  const tokens: string[] = [];
  for (const option of options) {
    const flags = [option.short, option.long].filter((flag): flag is string => Boolean(flag));
    tokens.push(...flags);

    if (expectsOptionValue(option)) {
      for (const flag of flags) {
        valueOptions.set(flag, STATIC_VALUE_OPTIONS[flag] ?? DYNAMIC_VALUE_OPTIONS[flag] ?? null);
      }
    }
  }
  return tokens;
}

function expectsOptionValue(option: Option): boolean {
  return option.flags.includes(" <") || option.flags.includes(" [");
}

function isDynamicValueSource(value: ValueCompletion): value is DynamicValueSource {
  return value === "template" || value === "model";
}

function renderPosixDynamicHelpers(): string {
  return `__miravo_template_ids() {
  if [[ -n "\${__miravo_template_ids_cache+x}" ]]; then
    printf '%s\\n' "$__miravo_template_ids_cache"
    return
  fi
  __miravo_template_ids_cache="$(miravo templates list --json 2>/dev/null | node -e '${JSON_ID_PARSER}' 2>/dev/null || true)"
  printf '%s\\n' "$__miravo_template_ids_cache"
}

__miravo_model_ids() {
  if [[ -n "\${__miravo_model_ids_cache+x}" ]]; then
    printf '%s\\n' "$__miravo_model_ids_cache"
    return
  fi
  __miravo_model_ids_cache="$(miravo models list --json 2>/dev/null | node -e '${JSON_ID_PARSER}' 2>/dev/null || true)"
  printf '%s\\n' "$__miravo_model_ids_cache"
}`;
}

function renderBashCompletion(tree: CompletionTree): string {
  const dynamicHelpers = renderPosixDynamicHelpers();
  const valueCases = renderBashValueCases(tree.valueOptions);
  const dynamicPathCases = renderBashDynamicPathCases(tree.nodes);
  const transitionCases = tree.transitions
    .map((entry) => `      "${entry.from}:${entry.token}") path="${entry.to}" ;;`)
    .join("\n");
  const suggestionCases = tree.nodes
    .map((node) => `    "${node.path}") suggestions="${node.suggestions.join(" ")}" ;;`)
    .join("\n");

  return `# bash completion for miravo. Generated by \`miravo completion bash\`.
${dynamicHelpers}

_miravo_completion() {
  local cur prev path word suggestions dynamic_suggestions
  local i
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"

${valueCases}

  path="miravo"
  for ((i = 1; i < COMP_CWORD; i++)); do
    word="\${COMP_WORDS[i]}"
    [[ "$word" == -* ]] && continue
    case "$path:$word" in
${transitionCases}
    esac
  done

  case "$path" in
${suggestionCases}
    *) suggestions="" ;;
  esac

  dynamic_suggestions=""
  case "$path" in
${dynamicPathCases}
  esac

  COMPREPLY=( $(compgen -W "$suggestions $dynamic_suggestions" -- "$cur") )
}

complete -F _miravo_completion miravo
`;
}

function renderBashValueCases(valueOptions: ReadonlyMap<string, ValueCompletion>): string {
  const knownCases: string[] = [];
  const unknownFlags: string[] = [];

  for (const [flag, values] of valueOptions) {
    if (values === null) {
      unknownFlags.push(flag);
    } else if (isDynamicValueSource(values)) {
      knownCases.push(
        `    ${flag}) COMPREPLY=( $(compgen -W "$(__miravo_${values}_ids)" -- "$cur") ); return ;;`,
      );
    } else {
      knownCases.push(
        `    ${flag}) COMPREPLY=( $(compgen -W "${values.join(" ")}" -- "$cur") ); return ;;`,
      );
    }
  }

  const unknownCase = unknownFlags.length > 0 ? [`    ${unknownFlags.join("|")}) return ;;`] : [];
  return `  case "$prev" in
${[...knownCases, ...unknownCase].join("\n")}
  esac`;
}

function renderBashDynamicPathCases(nodes: readonly CompletionNode[]): string {
  return nodes
    .filter((node): node is CompletionNode & { readonly dynamicValues: DynamicValueSource } =>
      Boolean(node.dynamicValues),
    )
    .map(
      (node) =>
        `    "${node.path}") dynamic_suggestions="$(__miravo_${node.dynamicValues}_ids)" ;;`,
    )
    .join("\n");
}

function renderZshCompletion(tree: CompletionTree): string {
  const dynamicHelpers = renderPosixDynamicHelpers();
  const valueCases = renderZshValueCases(tree.valueOptions);
  const dynamicPathCases = renderZshDynamicPathCases(tree.nodes);
  const transitionCases = tree.transitions
    .map((entry) => `      "${entry.from}:${entry.token}") path="${entry.to}" ;;`)
    .join("\n");
  const suggestionCases = tree.nodes
    .map((node) => `    "${node.path}") suggestions=(${node.suggestions.join(" ")}) ;;`)
    .join("\n");

  return `#compdef miravo
# zsh completion for miravo. Generated by \`miravo completion zsh\`.
${dynamicHelpers}

_miravo_completion() {
  local cur prev path word
  local -a suggestions dynamic_suggestions
  local i
  cur="\${words[CURRENT]}"
  prev="\${words[CURRENT-1]}"

${valueCases}

  path="miravo"
  for (( i = 2; i < CURRENT; i++ )); do
    word="\${words[i]}"
    [[ "$word" == -* ]] && continue
    case "$path:$word" in
${transitionCases}
    esac
  done

  case "$path" in
${suggestionCases}
    *) suggestions=() ;;
  esac

  dynamic_suggestions=()
  case "$path" in
${dynamicPathCases}
  esac

  compadd -- "\${suggestions[@]}" "\${dynamic_suggestions[@]}"
}

_miravo_completion "$@"
`;
}

function renderZshValueCases(valueOptions: ReadonlyMap<string, ValueCompletion>): string {
  const knownCases: string[] = [];
  const unknownFlags: string[] = [];

  for (const [flag, values] of valueOptions) {
    if (values === null) {
      unknownFlags.push(flag);
    } else if (isDynamicValueSource(values)) {
      knownCases.push(`    ${flag}) compadd -- \${(@f)"$(__miravo_${values}_ids)"}; return ;;`);
    } else {
      knownCases.push(`    ${flag}) compadd -- ${values.join(" ")}; return ;;`);
    }
  }

  const unknownCase = unknownFlags.length > 0 ? [`    ${unknownFlags.join("|")}) return ;;`] : [];
  return `  case "$prev" in
${[...knownCases, ...unknownCase].join("\n")}
  esac`;
}

function renderZshDynamicPathCases(nodes: readonly CompletionNode[]): string {
  return nodes
    .filter((node): node is CompletionNode & { readonly dynamicValues: DynamicValueSource } =>
      Boolean(node.dynamicValues),
    )
    .map(
      (node) =>
        `    "${node.path}") dynamic_suggestions=(\${(@f)"$(__miravo_${node.dynamicValues}_ids)"}) ;;`,
    )
    .join("\n");
}

function renderFishCompletion(tree: CompletionTree): string {
  const dynamicHelpers = renderFishDynamicHelpers();
  const transitionCases = tree.transitions
    .map(
      (entry) =>
        `            case "${entry.from}:${entry.token}"\n                set path "${entry.to}"`,
    )
    .join("\n");
  const suggestionRules = tree.nodes
    .flatMap((node) => renderFishSuggestionRules(node, tree.valueOptions))
    .join("\n");

  return `# fish completion for miravo. Generated by \`miravo completion fish\`.
${dynamicHelpers}

function __miravo_completion_path
    set -l path miravo
    set -l tokens (commandline -opc)

    if test (count $tokens) -gt 1
        for token in $tokens[2..-1]
            string match -q -- '-*' $token; and continue
            switch "$path:$token"
${transitionCases}
            end
        end
    end

    echo $path
end

${suggestionRules}
`;
}

function renderFishSuggestionRules(
  node: CompletionNode,
  valueOptions: ReadonlyMap<string, ValueCompletion>,
): string[] {
  const condition = `test "$(__miravo_completion_path)" = "${node.path}"`;
  const argumentSuggestions = node.suggestions.filter((suggestion) => !isOptionToken(suggestion));
  const rules: string[] = [];
  if (argumentSuggestions.length > 0) {
    rules.push(`complete -c miravo -f -n '${condition}' -a '${argumentSuggestions.join(" ")}'`);
  }
  if (node.dynamicValues !== undefined) {
    rules.push(`complete -c miravo -f -n '${condition}' -a '(__miravo_${node.dynamicValues}_ids)'`);
  }

  for (const suggestion of node.suggestions) {
    if (!isOptionToken(suggestion)) {
      continue;
    }

    const option = renderFishOption(suggestion, valueOptions.get(suggestion));
    if (option !== null) {
      rules.push(`complete -c miravo -f -n '${condition}' ${option}`);
    }
  }

  return rules;
}

function isOptionToken(token: string): boolean {
  return token.startsWith("-");
}

function renderFishOption(flag: string, values: ValueCompletion | undefined): string | null {
  const optionFlag = renderFishOptionFlag(flag);
  if (optionFlag === null) {
    return null;
  }

  if (values === undefined) {
    return optionFlag;
  }
  if (values === null) {
    return `${optionFlag} -x`;
  }
  if (isDynamicValueSource(values)) {
    return `${optionFlag} -x -a '(__miravo_${values}_ids)'`;
  }
  return `${optionFlag} -x -a '${values.join(" ")}'`;
}

function renderFishDynamicHelpers(): string {
  return `function __miravo_template_ids
    if set -q __miravo_template_ids_cache
        printf '%s\\n' $__miravo_template_ids_cache
        return
    end
    set -g __miravo_template_ids_cache (miravo templates list --json 2>/dev/null | node -e '${JSON_ID_PARSER}' 2>/dev/null)
    printf '%s\\n' $__miravo_template_ids_cache
end

function __miravo_model_ids
    if set -q __miravo_model_ids_cache
        printf '%s\\n' $__miravo_model_ids_cache
        return
    end
    set -g __miravo_model_ids_cache (miravo models list --json 2>/dev/null | node -e '${JSON_ID_PARSER}' 2>/dev/null)
    printf '%s\\n' $__miravo_model_ids_cache
end`;
}

function renderFishOptionFlag(flag: string): string | null {
  if (flag.startsWith("--")) {
    return `-l ${flag.slice(2)}`;
  }
  if (/^-[A-Za-z0-9]$/.test(flag)) {
    return `-s ${flag.slice(1)}`;
  }
  return null;
}
