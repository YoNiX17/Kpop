import { defineConfig } from 'vite';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// Custom plugin: server-side APIs (YouTube search + Spotify import)
function serverApiPlugin() {
    return {
        name: 'server-api',
        configureServer(server) {

            // ---- YouTube search ----
            server.middlewares.use('/api/yt-search', async (req, res) => {
                const url = new URL(req.url, 'http://localhost');
                const query = url.searchParams.get('q');
                if (!query) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Missing q param' })); return; }

                try {
                    const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
                    const response = await fetch(ytUrl, {
                        headers: { 'User-Agent': UA, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' },
                    });
                    if (!response.ok) throw new Error(`YouTube returned ${response.status}`);
                    const html = await response.text();

                    const match = html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s);
                    if (!match) throw new Error('Could not parse YouTube response');

                    const data = JSON.parse(match[1]);
                    const contents = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents
                        ?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || [];

                    const videos = [];
                    for (const item of contents) {
                        const v = item.videoRenderer;
                        if (!v) continue;
                        videos.push({
                            id: v.videoId,
                            title: v.title?.runs?.[0]?.text || 'Sans titre',
                            thumbnail: v.thumbnail?.thumbnails?.pop()?.url || '',
                            channel: v.ownerText?.runs?.[0]?.text || 'Inconnu',
                        });
                        if (videos.length >= 12) break;
                    }

                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(videos));
                } catch (err) {
                    console.error('YouTube search error:', err.message);
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: err.message }));
                }
            });

            // ---- YouTube playlist (uses InnerTube API for ALL videos) ----
            server.middlewares.use('/api/yt-playlist', async (req, res) => {
                const url = new URL(req.url, 'http://localhost');
                const listId = url.searchParams.get('list');
                if (!listId) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Missing list param' })); return; }

                try {
                    // Step 1: Fetch playlist page to get API key & client version
                    const ytUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`;
                    const pageRes = await fetch(ytUrl, {
                        headers: { 'User-Agent': UA, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' },
                    });
                    if (!pageRes.ok) throw new Error(`YouTube returned ${pageRes.status}`);
                    const html = await pageRes.text();

                    const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] || 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
                    const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] || '2.20240101.00.00';
                    const visitorData = html.match(/"VISITOR_DATA":"([^"]+)"/)?.[1] || '';

                    // Step 2: Use InnerTube next endpoint to get ALL playlist videos
                    const nextRes = await fetch(`https://www.youtube.com/youtubei/v1/next?key=${apiKey}`, {
                        method: 'POST',
                        headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            context: {
                                client: { clientName: 'WEB', clientVersion, hl: 'fr', gl: 'FR', visitorData },
                            },
                            playlistId: listId,
                        }),
                    });

                    if (!nextRes.ok) throw new Error(`InnerTube next returned ${nextRes.status}`);
                    const nextData = await nextRes.json();

                    const panel = nextData?.contents?.twoColumnWatchNextResults?.playlist?.playlist;
                    if (!panel?.contents?.length) throw new Error('Playlist vide ou privée');

                    const videos = [];
                    for (const item of panel.contents) {
                        const v = item.playlistPanelVideoRenderer;
                        if (!v?.videoId) continue;
                        videos.push({
                            id: v.videoId,
                            title: v.title?.simpleText || v.title?.runs?.[0]?.text || 'Sans titre',
                            thumbnail: v.thumbnail?.thumbnails?.pop()?.url || `https://img.youtube.com/vi/${v.videoId}/mqdefault.jpg`,
                            channel: v.shortBylineText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'Inconnu',
                        });
                    }

                    console.log(`YT Playlist: found ${videos.length} / ${panel.totalVideos || '?'} videos`);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(videos));
                } catch (err) {
                    console.error('YT Playlist error:', err.message);
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: err.message }));
                }
            });

            // ---- Spotify playlist tracks ----
            server.middlewares.use('/api/spotify-playlist', async (req, res) => {
                const url = new URL(req.url, 'http://localhost');
                const playlistUrl = url.searchParams.get('url');
                if (!playlistUrl) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Missing url param' })); return; }

                try {
                    // Extract playlist ID from Spotify URL
                    const idMatch = playlistUrl.match(/playlist\/([a-zA-Z0-9]+)/);
                    if (!idMatch) throw new Error('Invalid Spotify playlist URL');
                    const playlistId = idMatch[1];

                    // Fetch the Spotify embed page (public, no auth needed)
                    const embedUrl = `https://open.spotify.com/embed/playlist/${playlistId}`;
                    const response = await fetch(embedUrl, {
                        headers: {
                            'User-Agent': UA,
                            'Accept': 'text/html',
                            'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
                        },
                    });
                    if (!response.ok) throw new Error(`Spotify returned ${response.status}`);
                    const html = await response.text();

                    // Try to extract from __NEXT_DATA__ or resource JSON
                    let tracks = [];

                    // Method 1: Look for track list in the page
                    const nextDataMatch = html.match(/<script\s+id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
                    if (nextDataMatch) {
                        const nextData = JSON.parse(nextDataMatch[1]);
                        const entities = nextData?.props?.pageProps?.state?.data?.entity;
                        if (entities) {
                            const trackList = entities.trackList || [];
                            tracks = trackList.map(t => ({
                                title: t.title || '',
                                artist: t.subtitle || t.artists?.map(a => a.name).join(', ') || '',
                            }));
                        }
                    }

                    // Method 2: Look for embedded JSON in script resource links
                    if (tracks.length === 0) {
                        // Try fetching the Spotify API-like endpoint for the embed
                        const apiUrl = `https://api.spotify.com/v1/playlists/${playlistId}?fields=tracks.items(track(name,artists(name)))`;
                        // This won't work without auth, so try the oEmbed approach to at least get the name
                        // Fall back to scraping the full page
                        const pageUrl = `https://open.spotify.com/playlist/${playlistId}`;
                        const pageResp = await fetch(pageUrl, {
                            headers: {
                                'User-Agent': UA,
                                'Accept': 'text/html',
                                'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
                            },
                        });
                        if (pageResp.ok) {
                            const pageHtml = await pageResp.text();
                            // Spotify embeds structured data as JSON-LD
                            const ldMatch = pageHtml.match(/<script type="application\/ld\+json">(.*?)<\/script>/s);
                            if (ldMatch) {
                                const ld = JSON.parse(ldMatch[1]);
                                if (ld.track) {
                                    tracks = ld.track.map(t => ({
                                        title: t.name || '',
                                        artist: t.byArtist?.name || '',
                                    }));
                                }
                            }
                        }
                    }

                    if (tracks.length === 0) throw new Error('Could not extract tracks from playlist');

                    console.log(`Spotify: found ${tracks.length} tracks`);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(tracks));
                } catch (err) {
                    console.error('Spotify error:', err.message);
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: err.message }));
                }
            });

        },
    };
}

export default defineConfig({
    plugins: [serverApiPlugin()],
    server: {
        host: '0.0.0.0',
        port: 3000,
    },
});
