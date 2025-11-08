const http = require('http');
const url = require('url');
const dictionary = [
  "apple", "banana", "cat", "dog", "elephant",
  "forest", "green", "house", "island", "jungle",
  "kiwi", "lemon", "mountain", "night", "orange",
  "penguin", "queen", "river", "sun", "tree", "umbrella",
  "violet", "water", "xenon", "yellow", "zebra"
];
function generatePassword(numWords) {
  let password = [];
  for (let i = 0; i < numWords; i++) {
    const randomIndex = Math.floor(Math.random() * dictionary.length);
    password.push(dictionary[randomIndex]);
  }
  return password.join('-');
}
const server = http.createServer((req, res) => {
  res.statusCode = 200;
  const parsedUrl = url.parse(req.url, true);
  const numWords = parseInt(parsedUrl.query.x) || 4; // valor por defecto 4
  const password = generatePassword(numWords);
  res.setHeader('Content-Type', 'text/html; charset=UTF-8');
  res.write(`<h1> Contraseña aleatoria:</h1>`);
  res.write(`<p><strong>${password}</strong></p>`);
  res.end();
});
server.listen(3000, () => {
  console.log('Server running at port 3000 http://localhost:3000');
});
