-- Addresses in the activity log that were written down as ::ffff:10.0.0.7. From now on they are kept as 10.0.0.7.
UPDATE activity SET ip = substr(ip, 8) WHERE ip ~ '^::ffff:\d+\.\d+\.\d+\.\d+$';
