declare module 'claude-code' {
  interface PluginState {
    'linear-work-sync': {
      summary: Shaped<string>
      connected: boolean
    }
  }
}