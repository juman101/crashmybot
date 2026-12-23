// Everything on the site works without this file. It adds copy buttons, printing and live progress.
for (const button of document.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const label = button.textContent;
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Couldn't copy";
    }
    setTimeout(() => (button.textContent = label), 1500);
  });
}

for (const button of document.querySelectorAll(".print")) {
  button.hidden = false;
  button.addEventListener("click", () => window.print());
}

// Opened for printing so that the PDF holds every call, then put back.
let closed = [];
addEventListener("beforeprint", () => {
  closed = [...document.querySelectorAll(".call:not([open])")].filter((call) => call.tagName === "DETAILS");
  for (const call of closed) call.open = true;
});
addEventListener("afterprint", () => {
  for (const call of closed) call.open = false;
});

// While something is running, fetch the page again and swap in the part that changes.
const live = document.querySelector("[data-poll]");
if (live) {
  const poll = async () => {
    try {
      const response = await fetch(live.dataset.poll, { headers: { "X-Poll": "1" } });
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const next = page.querySelector("[data-poll]");
      if (response.ok && !next) return location.assign(live.dataset.poll);
      if (next && next.innerHTML !== live.innerHTML) live.innerHTML = next.innerHTML;
    } catch {
      // Offline for a moment: try again on the next round.
    }
    setTimeout(poll, 2500);
  };
  setTimeout(poll, 2500);
}
