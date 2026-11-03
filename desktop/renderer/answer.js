// Turns streamed answer text into the same layout as the site and the extension:
// the first line is the reply to say, the "- " lines are supporting bullets.

function cleanLine(line) {
  return line
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^([-*•]|\d+[.)])\s+/, '')
    .trim();
}

// Returns [{ type: 'say' | 'bullet', text }]. Exported so it can be tested without a browser.
export function parseAnswer(text) {
  const lines = [];
  text.split('\n').map((line) => line.trim()).filter(Boolean).forEach((line) => {
    const clean = cleanLine(line);
    if (!clean) return;
    lines.push({ type: /^([-*•]|\d+[.)])\s+/.test(line) ? 'bullet' : 'say', text: clean });
  });
  return lines;
}

export function buildAnswer(text) {
  const block = document.createElement('div');
  block.className = 'answer';
  let list = null;
  parseAnswer(text).forEach((line) => {
    if (line.type === 'bullet') {
      if (!list) {
        list = document.createElement('ul');
        block.append(list);
      }
      const item = document.createElement('li');
      item.textContent = line.text;
      list.append(item);
    } else {
      list = null;
      const say = document.createElement('p');
      say.className = 'say';
      say.textContent = line.text;
      block.append(say);
    }
  });
  return block;
}
