# Grudge Chess

A 3D browser chess game against a computer opponent that holds a grudge. Every time you beat it—by checkmate or on time—it studies the game, penalizes the moves that led to its loss, remembers the lines you play, and searches deeper on your next match.

## Features

- **Real-Time 3D Tabletop Scene**: Procedural walnut-and-maple chessboard with wood grain, turned Staunton-style chess pieces with PBR clearcoat materials, soft shadows, and an articulated 3D opponent across the table whose arm and hand physically pick up and hop pieces across squares.
- **Adaptive Grudge Engine**: Negamax search with alpha-beta pruning, persisted in `localStorage` (`gc-mem`). Each loss increments search depth (up to depth 4), penalizes losing move choices, and prioritizes move ordering against lines you have played before.
- **Physical Chess Clocks**: 10-minute match clocks with tactile lever press animations, captured-piece material tracking, Spacebar clock press shortcut, and an optional auto-press mode.
- **Procedural Audio & Views**: Synthesized Web Audio wooden piece placement, clock clicks, and check chimes, plus seated/overhead camera presets and fullscreen mode.

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

## Publish to GitHub & GitHub Pages

This repository includes a preconfigured GitHub Actions workflow (`.github/workflows/deploy.yml`) that builds and deploys the app to GitHub Pages on every push to `main`.

1. Initialize Git and commit the project:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: Grudge Chess"
   git branch -M main
   ```
2. Create a new repository on GitHub (via [github.com/new](https://github.com/new) or the GitHub CLI):
   ```bash
   gh repo create grudge-chess --public --source=. --remote=origin --push
   ```
   Or with an existing remote URL:
   ```bash
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
3. In your GitHub repository, open **Settings → Pages** and set **Source** to **GitHub Actions**. Your live site will publish automatically.
