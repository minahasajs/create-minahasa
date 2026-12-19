import minahasa, { defineApp } from 'minahasa';

const app = minahasa({
  openapi: {
    enabled: true,
    includeUndocumented: true,
  },
});

app.get('/', (request, response) => {
  response.status(200).json({
    success: true,
    host: request.host,
    message: 'Hello world!',
  });
});

export default defineApp({ app });
