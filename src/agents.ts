import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = "claude-opus-4-7";

let projectDir = "";

// ─── Tools ────────────────────────────────────────────────────────────────────

const TOOLS: Anthropic.Tool[] = [
  {
    name: "write_file",
    description: "Crea o sobreescribe un archivo. Crea directorios padres automáticamente.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Ruta relativa al proyecto" },
        content: { type: "string", description: "Contenido completo del archivo" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "read_file",
    description: "Lee el contenido de un archivo.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Ruta relativa al proyecto" },
      },
      required: ["path"],
    },
  },
  {
    name: "run_command",
    description: "Ejecuta un comando shell en el directorio del proyecto. Retorna stdout y stderr.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Comando a ejecutar" },
      },
      required: ["command"],
    },
  },
  {
    name: "list_files",
    description: "Lista todos los archivos de un directorio de forma recursiva.",
    input_schema: {
      type: "object",
      properties: {
        directory: { type: "string", description: "Ruta relativa (usa '.' para la raíz del proyecto)" },
      },
      required: ["directory"],
    },
  },
];

// ─── Tool Executor ─────────────────────────────────────────────────────────────

function runTool(name: string, input: Record<string, string>): string {
  switch (name) {
    case "write_file": {
      const full = path.join(projectDir, input.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, input.content, "utf-8");
      return `✅ Escrito: ${input.path}`;
    }
    case "read_file": {
      const full = path.join(projectDir, input.path);
      if (!fs.existsSync(full)) return `Archivo no encontrado: ${input.path}`;
      return fs.readFileSync(full, "utf-8");
    }
    case "run_command": {
      try {
        const output = execSync(input.command, {
          cwd: projectDir,
          timeout: 120_000,
          encoding: "utf-8",
          stdio: ["pipe", "pipe", "pipe"],
        });
        return output || "(sin salida)";
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; status?: number };
        return [
          `Código de salida: ${e.status ?? 1}`,
          e.stdout ? `STDOUT:\n${e.stdout}` : "",
          e.stderr ? `STDERR:\n${e.stderr}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      }
    }
    case "list_files": {
      const full = path.join(projectDir, input.directory ?? ".");
      if (!fs.existsSync(full)) return `Directorio no encontrado: ${input.directory}`;
      const walk = (dir: string, base: string): string[] =>
        fs.readdirSync(dir).flatMap((entry) => {
          const abs = path.join(dir, entry);
          const rel = path.join(base, entry);
          return fs.statSync(abs).isDirectory() ? walk(abs, rel) : [rel];
        });
      const files = walk(full, input.directory === "." ? "" : input.directory);
      return files.join("\n") || "(vacío)";
    }
    default:
      return `Tool desconocida: ${name}`;
  }
}

// ─── Agent Loop ────────────────────────────────────────────────────────────────

async function runAgent(
  label: string,
  system: string,
  userMessage: string,
  maxTokens = 8000
): Promise<string> {
  console.log(`\n${"─".repeat(60)}`);
  console.log(label);
  console.log("─".repeat(60) + "\n");

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: userMessage },
  ];

  let lastText = "";

  while (true) {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: maxTokens,
      thinking: { type: "adaptive" },
      system,
      tools: TOOLS,
      messages,
    });

    for (const block of response.content) {
      if (block.type === "text" && block.text.trim()) {
        lastText = block.text;
        console.log(block.text);
      }
    }

    if (response.stop_reason !== "tool_use") break;

    const results: Anthropic.ToolResultBlockParam[] = [];

    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      const preview = JSON.stringify(block.input).slice(0, 70);
      console.log(`\n  🔧 ${block.name}(${preview}${preview.length === 70 ? "..." : ""})`);
      const result = runTool(block.name, block.input as Record<string, string>);
      console.log(`     ${result.split("\n").slice(0, 3).join(" | ")}`);
      results.push({ type: "tool_result", tool_use_id: block.id, content: result });
    }

    messages.push({ role: "assistant", content: response.content });
    messages.push({ role: "user", content: results });
  }

  return lastText;
}

// ─── Agentes ──────────────────────────────────────────────────────────────────

async function plannerAgent(task: string): Promise<void> {
  await runAgent(
    "🧠 PLANIFICADOR — Scaffolding del proyecto",
    `Eres un arquitecto de software senior especializado en Clean Architecture.
Tu trabajo es preparar el proyecto con:
1. package.json con vitest y typescript como devDependencies
2. tsconfig.json con configuración estricta
3. src/plan.md con el plan detallado incluyendo:
   - Estructura de carpetas basada en Clean Architecture
   - Entidades del dominio e interfaces clave
   - Casos de uso identificados
   - Decisiones de diseño justificadas
4. Ejecutar "npm install" al final

Estructura de carpetas a usar (adáptala según la complejidad de la tarea):
src/
  domain/        ← entidades, interfaces, value objects (sin dependencias externas)
  application/   ← casos de uso, servicios de aplicación
  infrastructure/← implementaciones concretas (DB, APIs, filesystem, etc.)
  index.ts       ← barrel export público

package.json base:
{
  "name": "project",
  "version": "1.0.0",
  "scripts": { "test": "vitest run" },
  "devDependencies": {
    "vitest": "^2.0.0",
    "typescript": "^5.0.0",
    "@types/node": "^22.0.0"
  }
}

tsconfig.json base:
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  }
}`,
    `Prepara el proyecto para esta tarea:\n\n${task}`
  );
}

async function coderAgent(task: string, testErrors?: string): Promise<void> {
  const fixing = !!testErrors;
  await runAgent(
    fixing ? "💻 PROGRAMADOR — Corrigiendo errores de tests" : "💻 PROGRAMADOR — Implementando solución",
    `Eres un desarrollador TypeScript senior que aplica Clean Code y Clean Architecture de forma estricta.

ARQUITECTURA (respeta las capas del plan):
- domain/: solo entidades, interfaces y value objects — cero dependencias externas
- application/: casos de uso que orquestan el dominio — depende solo de interfaces
- infrastructure/: implementaciones concretas — la única capa que toca librerías externas
- Las dependencias siempre apuntan hacia adentro (infrastructure → application → domain)

PRINCIPIOS SOLID:
- S: cada clase/función tiene una única razón para cambiar
- O: extiende comportamiento con nuevas clases, no modificando las existentes
- L: las implementaciones son sustituibles por sus interfaces sin romper nada
- I: interfaces pequeñas y específicas, no interfaces "paraguas"
- D: depende de abstracciones (interfaces), no de implementaciones concretas

CLEAN CODE:
- Nombres que revelan intención: getUserById no getU, validateEmail no check
- Funciones de máximo 20 líneas con un solo nivel de abstracción
- Sin números o strings mágicos — usa constantes con nombre
- Sin comentarios que expliquen QUÉ hace el código; el código se explica solo
- Manejo de errores con tipos explícitos (Result<T, E> o errores tipados, no strings)
- Sin null — usa undefined o tipos Option/Maybe cuando algo puede no existir

ESTRUCTURA DE ARCHIVOS:
- Un concepto por archivo
- Barrel exports en index.ts de cada carpeta
- Exporta interfaces antes que implementaciones

NO escribas archivos de tests.
${fixing ? "Los tests están fallando — corrige SOLO archivos de implementación, NO los tests." : ""}`,
    fixing
      ? `Tarea: ${task}\n\nLos tests fallaron con estos errores:\n\n${testErrors}\n\nCorrige el código de implementación.`
      : `Implementa la solución para:\n\n${task}\n\nLee primero src/plan.md.`,
    16000
  );
}

async function testerAgent(task: string): Promise<void> {
  await runAgent(
    "🧪 TESTER — Escribiendo suite de tests",
    `Eres un QA engineer senior especializado en Vitest.
Tu trabajo es:
1. Leer la implementación con list_files(".") y read_file para entender el código
2. Escribir tests exhaustivos en src/*.test.ts con Vitest
3. Cubrir: happy path, edge cases, valores límite y manejo de errores
4. Cada test debe tener un nombre descriptivo

Reglas de imports:
- Tests: import { describe, it, expect, vi } from 'vitest'
- Implementación: import { MiClase } from './mi-archivo' (sin extensión)

NO ejecutes los tests, solo escríbelos.`,
    `Escribe los tests para la implementación de:\n\n${task}`,
    12000
  );
}

async function reviewerAgent(task: string, testsPassed: boolean): Promise<void> {
  await runAgent(
    "🔍 REVISOR — Revisión final del proyecto",
    `Eres un senior tech lead especializado en Clean Architecture y code review.
Tu trabajo es:
1. Listar todos los archivos con list_files(".")
2. Leer la implementación y los tests con read_file
3. Evaluar específicamente:
   - Arquitectura: ¿respeta las capas? ¿las dependencias apuntan hacia adentro?
   - SOLID: ¿se aplica cada principio? ¿hay violaciones?
   - Clean Code: nombres, tamaño de funciones, abstracciones, manejo de errores
   - Escalabilidad: ¿es fácil agregar nueva funcionalidad sin romper lo existente?
   - TypeScript: ¿tipos estrictos? ¿interfaces bien definidas? ¿sin any?
   - Tests: ¿cubren los casos de uso reales? ¿testean comportamiento, no implementación?
4. Responder con:
   ✅ Fortalezas
   ⚠️ Problemas (CRÍTICO / ADVERTENCIA / SUGERENCIA) con archivo y línea aproximada
   🔧 Mejoras concretas con código de ejemplo
   📊 Puntuación: X/10 (arquitectura X/10, clean code X/10, tests X/10)`,
    `Revisa el proyecto generado para:\n\n${task}\n\nEstado de tests: ${testsPassed ? "✅ Todos los tests pasan" : "⚠️ Los tests no pasaron"}`,
    8000
  );
}

// ─── Orquestador ──────────────────────────────────────────────────────────────

async function runMultiAgentPipeline(task: string): Promise<void> {
  console.log("═".repeat(60));
  console.log("🚀 SISTEMA MULTIAGENTE — DESARROLLO DE SOFTWARE");
  console.log("═".repeat(60));
  console.log(`\n📋 Tarea: ${task}`);
  console.log(`📁 Proyecto: ${projectDir}\n`);

  // 1. Planificador — scaffolding
  await plannerAgent(task);

  // 2. Programador — implementación inicial
  await coderAgent(task);

  // 3. Tester — escribe los tests
  await testerAgent(task);

  // 4. Ejecutar tests + feedback loop (máx 3 intentos)
  const MAX_ATTEMPTS = 3;
  let testsPassed = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    console.log(`\n${"─".repeat(60)}`);
    console.log(`▶  Ejecutando tests — intento ${attempt}/${MAX_ATTEMPTS}`);
    console.log("─".repeat(60));

    try {
      const output = execSync("npm test", {
        cwd: projectDir,
        timeout: 120_000,
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      console.log(output);
      testsPassed = true;
      console.log("✅ Todos los tests pasan");
      break;
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string };
      const errorOutput = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      console.log(errorOutput);

      if (attempt < MAX_ATTEMPTS) {
        console.log("\n🔄 Tests fallaron — el Programador va a corregir el código...");
        await coderAgent(task, errorOutput);
      } else {
        console.log("\n⚠️  Tests no pasaron después de 3 intentos");
      }
    }
  }

  // 5. Revisor — revisión final
  await reviewerAgent(task, testsPassed);

  console.log("\n" + "═".repeat(60));
  console.log("✅ Pipeline completado");
  console.log(`📁 Proyecto generado en: ${projectDir}`);
  if (!testsPassed) console.log("⚠️  Nota: algunos tests no pasaron");
  console.log("═".repeat(60));
}

// ─── Runner por agente individual ─────────────────────────────────────────────

function initProjectDir(): void {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  projectDir = path.join(process.cwd(), "projects", timestamp);
  fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
}

function scaffoldMinimal(task: string): void {
  fs.writeFileSync(
    path.join(projectDir, "package.json"),
    JSON.stringify(
      {
        name: "project",
        version: "1.0.0",
        scripts: { test: "vitest run" },
        devDependencies: { vitest: "^2.0.0", typescript: "^5.0.0", "@types/node": "^22.0.0" },
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(projectDir, "tsconfig.json"),
    JSON.stringify(
      { compilerOptions: { target: "ES2022", module: "commonjs", strict: true, esModuleInterop: true, skipLibCheck: true } },
      null,
      2
    )
  );
  fs.writeFileSync(path.join(projectDir, "src", "plan.md"), `# Tarea\n\n${task}\n`);
  execSync("npm install", { cwd: projectDir, stdio: "inherit" });
}

async function runSingleAgent(agent: string, task: string): Promise<void> {
  console.log("═".repeat(60));
  console.log(`🤖 AGENTE: ${agent.toUpperCase()}`);
  console.log("═".repeat(60));
  console.log(`\n📋 Tarea: ${task}`);
  console.log(`📁 Proyecto: ${projectDir}\n`);

  switch (agent) {
    case "planner":
      await plannerAgent(task);
      break;
    case "coder":
      scaffoldMinimal(task);
      await coderAgent(task);
      break;
    case "tester":
      await testerAgent(task);
      break;
    case "reviewer":
      await reviewerAgent(task, false);
      break;
    default:
      console.error(`Agente desconocido: "${agent}". Usa: planner | coder | tester | reviewer`);
      process.exit(1);
  }

  console.log("\n" + "═".repeat(60));
  console.log(`✅ ${agent} completado — proyecto en: ${projectDir}`);
  console.log("═".repeat(60));
}

// ─── Punto de entrada ──────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const agentFlag = args.find((a) => a.startsWith("--agent="));
const agentOnly = agentFlag?.split("=")[1];
const task = args.find((a) => !a.startsWith("--")) ||
  "Crea una función TypeScript para validar y sanitizar datos de formulario de registro de usuario (nombre, email, contraseña), con tipos correctos y manejo de errores";

initProjectDir();

const run = agentOnly
  ? runSingleAgent(agentOnly, task)
  : runMultiAgentPipeline(task);

run.catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
