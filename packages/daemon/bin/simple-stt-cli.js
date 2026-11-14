#!/usr/bin/env node
// packages/daemon/bin/simple-stt-cli.js

const { Command, Option } = require('commander')
const { Commands } = require('../cli/commands.cjs')
const { safeText } = require('../cli/client.cjs')

function collect(value, previous = []) {
  return [...previous, value]
}

function port(value) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1 || number > 65535)
    throw new Error('Port must be between 1 and 65535')
  return number
}

function createProgram(options = {}) {
  const commands = options.commands || new Commands(options)
  const program = new Command()
  program.name('simple-stt')
    .description('Simple STT local service')
    .version(require('../package.json').version)
    .showHelpAfterError()
  if (options.output) program.configureOutput({
    writeOut: text => options.output.write(text),
    writeErr: text => (options.errorOutput || options.output).write(text),
  })
  const configure = command => command
    .option('--root-dir <directory>', 'Use an isolated service directory')
    .option('--config <file>', 'Read service configuration')
    .option('--data-root <directory>', 'Use this data directory')
  const run = action => async values => commands.execute(action, values)
  configure(program.command('start')
    .description('Start the local service'))
    .option('-p, --port <port>', 'Service port', port)
    .option('--allow-origin <origin>', 'Authorize an exact client origin',
      collect)
    .option('--grant <capability>', 'Enable a client capability', collect)
    .option('--require-token', 'Also require a client authorization token')
    .option('--web [directory]', 'Serve the default or specified built Web app')
    .option('--no-web', 'Run the service without a web client')
    .option('--no-tui', 'Keep a foreground text session')
    .option('--detach', 'Return when the service is ready')
    .option('-j, --json', 'Print structured status')
    .action(run('start'))
  configure(program.command('attach')
    .description('Attach to the running service'))
    .option('--no-tui', 'Use a foreground text session')
    .action(run('attach'))
  for (const name of ['status', 'health', 'stop', 'restart'])
    configure(program.command(name)
      .description({
        status: 'Show service status',
        health: 'Check service readiness',
        stop: 'Stop the selected daemon',
        restart: 'Restart the selected daemon',
      }[name]))
      .option('-j, --json', 'Print structured status')
      .action(run(name))
  configure(program.command('logs').description('Show recent service logs'))
    .option('-f, --follow', 'Follow service logs')
    .action(run('logs'))
  configure(program.command('config').description('Show service settings'))
    .action(run('config'))
  configure(program.command('credentials')
    .description('Show the client connection token'))
    .action(run('credentials'))
  program.command('_serve', { hidden: true })
    .addOption(new Option('--runtime-root <directory>').hideHelp())
    .addOption(new Option('--instance <id>').hideHelp())
    .action(run('_serve'))
  return program
}

async function main(argv = process.argv, options = {}) {
  const program = createProgram(options)
  await program.parseAsync(argv)
}

if (require.main === module)
  main().catch(error => {
    process.stderr.write(safeText(error.message) + '\n')
    process.exitCode = 1
  })

module.exports = { createProgram, main, port }
