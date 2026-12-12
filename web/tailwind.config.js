/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Cool slate ramp: a grey page, white cards on it, a dark navy sidebar.
        // The page is tinted so the cards read as sheets instead of white on white.
        bg: '#ECEEF3',
        surface: '#FFFFFF',
        raised: '#EEF0F5',
        side: '#141A33',
        ink: {
          DEFAULT: '#151A2D',
          2: '#434A5C',
          3: '#636A7A',
        },
        // Ledger indigo, carried over from the QA console. Used rarely:
        // primary action, selection, the one figure that matters.
        brand: {
          DEFAULT: '#3B4A9F',
          dark: '#2F3C85',
          soft: '#EEF0F8',
        },
        good: { DEFAULT: '#1F7A4D', soft: '#EAF4EE' },
        bad: { DEFAULT: '#B3362C', soft: '#FAEDEB' },
        warn: { DEFAULT: '#9A5B0B', soft: '#FBF3E4' },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      borderColor: {
        line: 'rgba(21,26,45,0.12)',
      },
      boxShadow: {
        card: '0 1px 2px rgba(21,26,45,0.06), 0 1px 3px rgba(21,26,45,0.04)',
        float: '0 10px 30px rgba(21,26,45,0.14)',
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [],
};
