# Contributing to TODOforAI CLI

Thanks for your interest in improving TODOforAI CLI. Bug reports, documentation fixes, tests, and focused pull requests are welcome.

## Before you start

- Search existing issues and pull requests.
- For a security vulnerability, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
- By participating, you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Development

Requires Node.js 20+ and Bun.

```sh
git clone https://github.com/todoforai/cli.git
cd cli
bun install
bun run build
```

Run from source:

```sh
bun run src/index.ts --help
```

## Pull requests

1. Keep the change focused and explain the problem it solves.
2. Include the commands you ran and their results.
3. Update documentation and examples when behavior changes.
4. Avoid unrelated formatting or refactoring.
5. Be responsive to review feedback.

## License

By contributing, you agree that your contributions will be licensed under the repository's [MIT License](LICENSE).
