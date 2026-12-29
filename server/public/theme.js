// Runs before the page is drawn, so the chosen theme does not flash.
const chosenTheme = localStorage.getItem('theme');
if (chosenTheme) document.documentElement.dataset.theme = chosenTheme;
