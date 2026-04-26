export function splitArgv(argv = []) {
  const separatorIndex = argv.indexOf('--');
  if (separatorIndex < 0) {
    return {
      mainArgv: [...argv],
      passthroughArgv: [],
    };
  }
  return {
    mainArgv: argv.slice(0, separatorIndex),
    passthroughArgv: argv.slice(separatorIndex + 1),
  };
}

export function parseOptionArgs(argv = []) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h') {
      args.help = true;
      continue;
    }
    if (arg === '-y') {
      args.y = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const [rawKey, inlineValue] = arg.slice(2).split(/=(.*)/s, 2);
      const value = inlineValue !== undefined
        ? inlineValue
        : argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : true;
      args[rawKey] = value;
      continue;
    }
    args._.push(arg);
  }
  return args;
}
