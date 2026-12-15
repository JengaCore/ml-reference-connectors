#!/usr/bin/env node

'use strict';

/**
 * Scaffolds a connector project from the templates shipped inside this package.
 *
 * The templates are the ones published alongside the installed version, so what
 * is scaffolded matches the library the operator installed. Nothing is cloned at
 * run time, so a moving `main` cannot change the output and no temporary
 * directory is created for a symlink race to exploit.
 */

const fs = require("fs");
const path = require("path");

const VALID_MODES = ["fxp", "dfsp"];
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Files rendered as text. Everything else is copied byte for byte. */
const RENDERABLE_EXTENSIONS = new Set([
  ".json", ".yml", ".yaml", ".md", ".ts", ".js", ".mjs", ".cjs", ".example", ".env", ".txt", "",
]);

/** Files never copied into a scaffolded project. */
const EXCLUDED = new Set(["node_modules", "dist", "coverage", ".git"]);

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-m" || arg === "--mode") opts.mode = argv[++i];
    else if (arg === "-n" || arg === "--name") opts.name = argv[++i];
    else if (arg === "-h" || arg === "--help") opts.help = true;
  }
  return opts;
}

const USAGE = `Usage: create-cc --mode <fxp|dfsp> --name <project-name>

  -m, --mode  Mode: fxp or dfsp
  -n, --name  Name of the connector project (lowercase letters, digits, hyphens)
`;

/**
 * Substitutes the single supported token. No template engine runs over the
 * files, so a `<%` sequence in a template cannot execute code locally.
 */
function render(content, data) {
  return content.replace(/<%[=-]?\s*projectName\s*-?%>/g, data.projectName);
}

function copyTemplateDir(src, dest, data) {
  fs.mkdirSync(dest, { recursive: true });

  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (EXCLUDED.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyTemplateDir(srcPath, destPath, data);
      continue;
    }
    if (!entry.isFile()) continue;

    if (RENDERABLE_EXTENSIONS.has(path.extname(entry.name))) {
      fs.writeFileSync(destPath, render(fs.readFileSync(srcPath, "utf-8"), data));
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  const { mode, name, help } = parseArgs(process.argv.slice(2));

  if (help) {
    console.log(USAGE);
    return;
  }
  if (!mode || !name) {
    return fail(`Both --mode and --name options are required.\n\n${USAGE}`);
  }
  if (!VALID_MODES.includes(mode)) {
    return fail(`Invalid mode. Must be one of: ${VALID_MODES.join(", ")}`);
  }
  if (!NAME_PATTERN.test(name)) {
    return fail(
      `Invalid name "${name}". Use lowercase letters, digits and hyphens, up to 64 characters.`
    );
  }

  const cwd = process.cwd();
  const destDir = path.resolve(cwd, name);
  // The validated name cannot traverse, but the result is checked regardless.
  if (destDir !== path.join(cwd, name)) {
    return fail(`Refusing to write outside the working directory.`);
  }
  if (fs.existsSync(destDir)) {
    return fail(`Folder "${name}" already exists in this directory.`);
  }

  const templatePath = path.join(__dirname, "..", "examples", mode);
  if (!fs.existsSync(templatePath)) {
    return fail(`Template "${mode}" is not present in this installation.`);
  }

  try {
    console.log(`Rendering ${mode} template with project name "${name}"...`);
    copyTemplateDir(templatePath, destDir, { projectName: name });
    console.log(`Connector project created at ${destDir}`);
  } catch (err) {
    fail(`Error: ${err.message}`);
  }
}

main();
