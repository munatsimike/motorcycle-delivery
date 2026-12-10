const productionBackend = 'https://motorcycle-delivery-production.up.railway.app';

export function deploymentConfig(env) {
  const development = env.VERCEL_GIT_COMMIT_REF === 'development' || env.RIDERS_DEPLOY_ENV === 'development';
  let backend = productionBackend;
  if (development) {
    const origin = env.RIDERS_DEVELOPMENT_BACKEND_ORIGIN?.trim().replace(/\/$/, '');
    const parsed = origin ? new URL(origin) : null;
    if (!parsed || parsed.protocol !== 'https:' || parsed.origin !== origin || origin === productionBackend) {
      throw new Error('Set RIDERS_DEVELOPMENT_BACKEND_ORIGIN to the separate Railway Development HTTPS origin.');
    }
    if (env.VITE_API_BASE_URL?.trim()) {
      throw new Error('Development must use the same-origin API rewrites. Unset VITE_API_BASE_URL.');
    }
    backend = origin;
  }
  return {
    "rewrites": [
      {
        "source": "/auth/:path*",
        "destination": `${backend}/auth/:path*`
      },
      {
        "source": "/customers/:path*",
        "destination": `${backend}/customers/:path*`
      },
      {
        "source": "/service-area",
        "destination": `${backend}/service-area`
      },
      {
        "source": "/((?!auth(?:/|$)|customers(?:/|$)).*)",
        "destination": "/index.html"
      }
    ],
    "headers": [
      {
        "source": "/(.*)",
        "headers": [
          {
            "key": "Content-Security-Policy",
            "value": "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'sha256-NY6aPlFpQ7sjLfuT8KMWJKleqA8Vc7dwYujZxaty+bk=' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://maps.gstatic.com https://maps.googleapis.com https://*.googleusercontent.com https://*.ggpht.com; connect-src 'self' https://maps.googleapis.com https://maps.gstatic.com https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com; worker-src 'self'; manifest-src 'self'"
          },
          {
            "key": "X-Content-Type-Options",
            "value": "nosniff"
          },
          {
            "key": "X-Frame-Options",
            "value": "DENY"
          },
          {
            "key": "Referrer-Policy",
            "value": "strict-origin-when-cross-origin"
          },
          {
            "key": "Permissions-Policy",
            "value": "accelerometer=(), camera=(), geolocation=(self), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()"
          }
        ]
      }
    ]
  };
}

export const config = deploymentConfig(process.env);
