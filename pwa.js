(() => {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/service-worker.js").catch(() => {
      const status = document.getElementById("pwaStatus");
      if (status) status.textContent = "Offline app support could not be enabled on this device.";
    }));
  }
  const iosDevice = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  const status = document.getElementById("pwaStatus");
  if (iosDevice && !standalone && status) status.textContent = "On iPhone: Share → Add to Home Screen";
  let installPrompt = null;
  const button = document.getElementById("pwaInstallButton");
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event;
    if (button) button.hidden = false;
  });
  button?.addEventListener("click", async () => {
    if (!installPrompt) return;
    const promptEvent = installPrompt;
    installPrompt = null;
    button.disabled = true;
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (status) status.textContent = choice?.outcome === "accepted"
        ? "Sanora Spaces is being installed on your device…"
        : "Installation was cancelled. You can install Sanora Spaces later from your browser menu.";
    } catch {
      if (status) status.textContent = "The install prompt could not be opened. Use your browser menu to install Sanora Spaces.";
    } finally {
      button.hidden = true;
      button.disabled = false;
    }
  });
  window.addEventListener("appinstalled", () => {
    if (button) button.hidden = true;
    const status = document.getElementById("pwaStatus");
    if (status) status.textContent = "Sanora Spaces has been added to your device.";
  });
})();
