/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: ['class'],
    content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
  	extend: {
  		fontFamily: {
  			// Brand: Outfit for body copy, Space Mono for headings, labels and buttons.
  			sans: ['var(--font-outfit)', 'system-ui', 'sans-serif'],
  			display: ['var(--font-space-mono)', 'ui-monospace', 'monospace'],
  			mono: ['var(--font-space-mono)', 'ui-monospace', 'monospace']
  		},
  		boxShadow: {
  			// Brand: depth is printed, not lit. Hard, unblurred offset shadows in retro brown.
  			sm: '2px 2px 0 rgb(128 76 55 / 0.15)',
  			DEFAULT: '3px 3px 0 rgb(128 76 55 / 0.16)',
  			md: '4px 4px 0 rgb(128 76 55 / 0.17)',
  			lg: '5px 5px 0 rgb(128 76 55 / 0.18)',
  			xl: '6px 6px 0 rgb(128 76 55 / 0.20)',
  			'2xl': '8px 8px 0 rgb(128 76 55 / 0.20)',
  			plate: '5px 5px 0 rgb(128 76 55 / 0.18)',
  			'plate-hover': '7px 7px 0 rgb(69 196 194 / 0.35)'
  		},
  		colors: {
  			// Neato Ventures palette. See src/lib/brand.ts and the brand guidelines.
  			brand: {
  				cream: '#F6F5EE',
  				plate: '#F0EEE6',
  				ink: '#291A14',
  				teal: '#45C4C2',
  				'teal-ink': '#1E6B6B',
  				orange: '#F75A33',
  				'orange-ink': '#A53012',
  				mustard: '#F2C84A',
  				retro: '#804C37',
  				border: '#CFC2BE',
  				bezel: '#2A1B14',
  				phosphor: '#A8F7C9'
  			},
  			// Brand rule: never pure white or cool grey. White maps to cream, grey to warm browns.
  			white: '#F6F5EE',
  			gray: {
  				50: '#F6F5EE',
  				100: '#F0EEE6',
  				200: '#E4DED6',
  				300: '#CFC2BE',
  				400: '#A2918A',
  				500: '#74625A',
  				600: '#5A4840',
  				700: '#44332C',
  				800: '#34241E',
  				900: '#291A14',
  				950: '#1A0F0B'
  			},
  			// Brand rule: teal is structure and status. Former blue accents become teal.
  			blue: {
  				50: '#EDF9F9',
  				100: '#D3F1F0',
  				200: '#A9E3E2',
  				300: '#78D3D1',
  				400: '#45C4C2',
  				500: '#2B9593',
  				600: '#1E7473',
  				700: '#1E6B6B',
  				800: '#185353',
  				900: '#134444',
  				950: '#0C2A2A'
  			},
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			tertiary: '#64748b',
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			chart: {
  				'1': 'hsl(var(--chart-1))',
  				'2': 'hsl(var(--chart-2))',
  				'3': 'hsl(var(--chart-3))',
  				'4': 'hsl(var(--chart-4))',
  				'5': 'hsl(var(--chart-5))'
  			}
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: '0'
  				},
  				to: {
  					height: 'var(--radix-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--radix-accordion-content-height)'
  				},
  				to: {
  					height: '0'
  				}
  			},
  			'mascot-float': {
  				'0%, 100%': { transform: 'translateY(0)' },
  				'50%': { transform: 'translateY(-6px)' }
  			},
  			'mascot-breathe': {
  				'0%, 100%': { transform: 'translateY(2px) scale(1)' },
  				'50%': { transform: 'translateY(2px) scale(1.025)' }
  			},
  			'mascot-zzz': {
  				'0%': { opacity: '0', transform: 'translate(0, 0) scale(0.6)' },
  				'20%': { opacity: '0.9' },
  				'100%': { opacity: '0', transform: 'translate(0.8em, -1.8em) scale(1.15)' }
  			},
  			'mascot-hop': {
  				'0%': { transform: 'translateY(110%)' },
  				'55%': { transform: 'translateY(-12%)' },
  				'75%': { transform: 'translateY(4%)' },
  				'100%': { transform: 'translateY(0)' }
  			},
  			'mascot-thumb': {
  				'0%, 100%': { transform: 'rotate(-10deg) scale(1)' },
  				'50%': { transform: 'rotate(12deg) scale(1.12)' }
  			}
  		},
  		animation: {
  			'accordion-down': 'accordion-down 0.2s ease-out',
  			'accordion-up': 'accordion-up 0.2s ease-out',
  			'mascot-float': 'mascot-float 3.2s ease-in-out infinite',
  			'mascot-breathe': 'mascot-breathe 4.8s ease-in-out infinite',
  			'mascot-zzz': 'mascot-zzz 3.3s ease-out infinite',
  			'mascot-hop': 'mascot-hop 0.7s cubic-bezier(0.3, 1.4, 0.5, 1) both',
  			'mascot-thumb': 'mascot-thumb 0.9s ease-in-out 0.5s 3'
  		}
  	}
  },
  plugins: [
    require("tailwindcss-animate"),
    require("@tailwindcss/typography"),
    require("@tailwindcss/container-queries"),
  ],
}