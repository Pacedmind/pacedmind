/* eslint-disable @typescript-eslint/no-require-imports */
const { AndroidConfig, withAndroidColors, withAndroidStyles } = require("expo/config-plugins");

/**
 * The window Android shows before the app draws: the app's own near-black, with nothing on it, so the opening
 * animation (opening.jsx) draws the emblem on the same background. Without this, Android showed the logo on white
 * (the template's splash) and the day-night theme's white window behind it.
 */
const BACKGROUND = "#010101";
const COLOR = "splashscreen_background";

module.exports = function withDarkLaunch(config) {
  config = withAndroidColors(config, (c) => {
    c.modResults = AndroidConfig.Colors.assignColorValue(c.modResults, { name: COLOR, value: BACKGROUND });
    return c;
  });
  return withAndroidStyles(config, (c) => {
    const themes = [AndroidConfig.Styles.getAppThemeGroup(), { name: "Theme.App.SplashScreen", parent: "AppTheme" }];
    for (const parent of themes) {
      for (const [name, value, targetApi] of [
        ["android:windowBackground", `@color/${COLOR}`],
        ["android:windowSplashScreenBackground", `@color/${COLOR}`, "31"],
        ["android:windowSplashScreenAnimatedIcon", "@android:color/transparent", "31"],
      ]) {
        c.modResults = AndroidConfig.Styles.assignStylesValue(c.modResults, { add: true, parent, name, value, targetApi });
      }
    }
    return c;
  });
};
