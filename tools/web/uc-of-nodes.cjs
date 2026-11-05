// UC di appartenenza di ogni nodo: la sezione «UC NN» che lo contiene nel metadata Figma.
const fs = require("fs");

module.exports = function ucOfNodes() {
  const map = {};
  let cur = 0;
  for (const l of fs.readFileSync(__dirname + "/../../docs/figma/metadata-29-223.xml", "utf8").split("\n")) {
    const m = l.match(/^\s*<(\w+) id="([^"]+)" name="([^"]*)"/);
    if (!m || m[1] === "canvas" || m[1] === "symbol") continue;
    if (m[1] === "section") cur = Number((/^UC (\d\d)/.exec(m[3]) || [0, 0])[1]);
    map[m[2]] = cur;
  }
  return map;
};
