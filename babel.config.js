const plainEffectYields = require('./metro/plain-effect-yields');

module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      [plainEffectYields, { version: plainEffectYields.version }],
      [
        'babel-plugin-module-resolver',
        {
          alias: {
            '^@/assets/(.+)': './assets/\\1',
            '^@/(.+)': './src/\\1',
          },
        },
      ],
      'react-native-reanimated/plugin',
    ],
  };
}; 
