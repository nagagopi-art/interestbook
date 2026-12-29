// Runs before the page is drawn, so the chosen theme does not flash.
const chosenTheme = localStorage.getItem('theme');
if (chosenTheme) document.documentElement.dataset.theme = chosenTheme;

// Inside the Android app the system already keeps the page clear of the status bar. Asking for the full
// screen as well made the green bar twice as tall on some phones. iPhones still need the setting.
if (window.Capacitor?.isNativePlatform?.()) document.querySelector('meta[name=viewport]').content = 'width=device-width, initial-scale=1';
