#!/usr/bin/env node
import { runSendFileTool } from '../dist/file-tool.js';

process.exitCode = await runSendFileTool(process.argv.slice(2));
