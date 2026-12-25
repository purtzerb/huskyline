/**
 * Loaded into omp by `askOn`: before anything is sent, the session is held to the one account named in the environment and
 * loses every tool. When either cannot be done it ends there. omp then uses no other account and no key for it.
 */
export default pi => {
  pi.on('tool_call', () => ({block: true, reason: 'There are no tools here'}));
  pi.on('session_start', async (_, ctx) => {
    try {
      ctx.modelRegistry.authStorage.sessions.restrict('anthropic', ctx.sessionManager.getSessionId(), [process.env.HUSKYLINE_ONLY_ACCOUNT]);
      await pi.setActiveTools([]);
      if (pi.getActiveTools().length) throw new Error('A tool is left');
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      process.exit(9);
    }
  });
};
