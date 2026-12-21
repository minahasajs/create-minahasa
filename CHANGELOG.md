# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.0.3] - 2026-12-21

### Changed

- Update minahasa dependencies on all templates to v0.0.15

## [0.0.2] - 2026-12-21

### Changed

- Install the CLI globally through the active npm configuration when it is missing. Offer a compatible update when an older global CLI is present.
- Record the required CLI API for each template at build time. If global setup cannot be verified, offer to install project dependencies and provide manual recovery steps. Start development automatically only after the CLI and dependency installation succeed.

### Breaking changes

- New TypeScript, CommonJS and ES module projects omit the local CLI dependency. Their CLI scripts require a compatible global CLI on PATH or a compatible CLI installed locally.

## [0.0.1] - 2026-12-20

### Changed

- Update @minahasa.js/cli package version to v0.0.1

## [0.0.0] - 2026-12-17

### Added

- First implementation create-minahasa project
