const { default: minahasa, defineApp } = require('minahasa');

const app = minahasa();

app.get('/', (_request, response) => {
  response.status(200).json({
    success: true,
    name: process.env['APP_NAME'],
    message: 'Hello world!',
  });
});

module.exports = app;
