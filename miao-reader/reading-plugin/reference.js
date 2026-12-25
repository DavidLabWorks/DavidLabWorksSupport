const urlInput = document.querySelector("#book-url");
const promptOutput = document.querySelector("#ai-prompt code");
const promptTemplate = promptOutput.textContent;

urlInput.addEventListener("input", () => {
  promptOutput.textContent = promptTemplate.replace("{{BOOK_URL}}", () =>
    urlInput.value.trim() || "{{BOOK_URL}}"
  );
});

for (const button of document.querySelectorAll("[data-copy]")) {
  const target = document.querySelector(button.dataset.copy);
  const status = document.querySelector(button.dataset.status);
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(target.textContent);
      status.textContent = button.dataset.copied;
    } catch {
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = button.dataset.select;
    }
  });
}

const example = document.querySelector("#example-code code");
const exampleButton = document.querySelector('[data-copy="#example-code code"]');
try {
  const response = await fetch(example.dataset.source);
  if (!response.ok) throw new Error("Example request failed");
  example.textContent = await response.text();
  exampleButton.disabled = false;
} catch {
  example.textContent = example.dataset.error;
}
