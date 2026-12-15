#!/usr/bin/env node

'use strict';

/**
 * Copies the API specifications into the build output.
 *
 * Replaces `cpx`, which is unmaintained and dragged a vulnerable `glob`/`tar`
 * chain into the toolchain for one recursive copy.
 */

const fs = require('fs');
const path = require('path');

const from = path.join(__dirname, '..', 'src', 'api-spec');
const to = path.join(__dirname, '..', 'dist', 'api-spec');

fs.mkdirSync(to, { recursive: true });
fs.cpSync(from, to, { recursive: true });
console.log(`Copied API specifications to ${to}`);
