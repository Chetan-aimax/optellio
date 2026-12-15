import { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize, KeyboardStyle } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  appId: 'com.optillio.app',
  appName: 'OPTILLIO',
  webDir: 'www',
  server: {
    androidScheme: 'https',
    cleartext: true
  },
  plugins: {
    Keyboard: {
      // Use imported enums to satisfy TypeScript requirements for the Keyboard plugin config
      resize: KeyboardResize.Body,
      style: KeyboardStyle.Dark,
      resizeOnFullScreen: true
    },
    StatusBar: {
      backgroundColor: '#1e3a8a',
      style: 'DARK'
    }
  }
};

export default config;
