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
        "source": "/admin/:path*",
        "destination": `${backend}/admin/:path*`
      },
      {
        "source": "/(.*)",
        "destination": "/index.html"
      }
    ],
    "headers": [
      {
        "source": "/(.*)",
        "headers": [
          {
            "key": "Content-Security-Policy",
            "value": `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' blob:; connect-src 'self' ${backend}; worker-src 'none'; manifest-src 'self'`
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
            "value": "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()"
          },
          {
            "key": "Strict-Transport-Security",
            "value": "max-age=31536000; includeSubDomains"
          }
        ]
      }
    ]
  };
}

export const config = deploymentConfig(process.env);
