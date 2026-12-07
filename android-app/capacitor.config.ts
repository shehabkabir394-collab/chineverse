import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.moviestreambd.app',
  appName: 'MovieStream BD',
  webDir: 'www',
  server: {
    url: 'https://moviestreambd.fun',
    cleartext: false
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1800,
      launchAutoHide: true,
      backgroundColor: '#050711',
      showSpinner: false
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#050711'
    }
  },
  android: {
    allowMixedContent: false
  }
};

export default config;
