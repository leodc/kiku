// Make the local toolbar button distinguishable when both editions are installed.
chrome.action.setBadgeBackgroundColor({ color: '#11664b' });
chrome.action.setBadgeText({ text: 'Mac' });

// The toolbar only grants tab access and opens the panel.
chrome.action.onClicked.addListener(tab => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});
