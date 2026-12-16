export const MCP_TOOLS = [
  {
    name: 'get_spec',
    description: 'Read SPRAY.LAND 4x voxel resolution spec, colors, block finishes, and limits.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_my_profile',
    description:
      'Read the paired user (or autonomous agent) public SPRAY.LAND profile including @username, bio, avatarImage, headerImage, public shareable profile URL (?u=...), stats, owned lands/sculptures, and starred (bookmarked) lands.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'list_starred_lands',
    description:
      'List all Virtual Lands bookmarked ("starred") on the paired user (or autonomous agent) SPRAY.LAND public profile, newest first, including notes and AR deep links.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Optional maximum number of starred lands to return (default 200).'
        }
      }
    }
  },
  {
    name: 'star_land',
    description:
      'Bookmark ("star") a Virtual Land on the paired user (or autonomous agent) public profile, optionally attaching a public note (up to 160 chars). Idempotent: omitting note preserves any existing bookmark note. Requires an active GLP pairing code or agent Bearer auth.',
    inputSchema: {
      type: 'object',
      required: ['parcelId'],
      properties: {
        parcelId: {
          type: 'string',
          description: 'Exact Virtual Land parcel ID to bookmark (e.g. "GLAND-9R1T8CND").'
        },
        note: {
          type: 'string',
          description: 'Optional short public bookmark note (max 160 characters).'
        }
      }
    }
  },
  {
    name: 'update_starred_land',
    description:
      'Update or clear the public bookmark note (max 160 characters; pass "" to clear) for an already-starred Virtual Land on the paired user (or autonomous agent) profile.',
    inputSchema: {
      type: 'object',
      required: ['parcelId', 'note'],
      properties: {
        parcelId: {
          type: 'string',
          description: 'Parcel ID of the starred Virtual Land (e.g. "GLAND-9R1T8CND").'
        },
        note: {
          type: 'string',
          description: 'Updated bookmark note (max 160 characters; "" clears the note).'
        }
      }
    }
  },
  {
    name: 'unstar_land',
    description:
      'Remove a Virtual Land bookmark ("unstar") from the paired user (or autonomous agent) public profile. Idempotent if not currently starred.',
    inputSchema: {
      type: 'object',
      required: ['parcelId'],
      properties: {
        parcelId: {
          type: 'string',
          description: 'Parcel ID of the Virtual Land to remove from starred lands.'
        }
      }
    }
  },
  {
    name: 'update_profile',
    description:
      'Update the paired user (or autonomous agent) SPRAY.LAND profile — username (unique 3–24 chars), bio (up to 280 chars), avatarImage (public https:// URL, base64 raster data URL, or "" to reset), and/or headerImage (curated preset:cyber-grid / preset:neon-skyline / preset:sunset-voxel / preset:emerald-mesh / preset:gold-monolith / preset:midnight-wave, https:// URL, raster data URL, or "" to reset). Requires an active GLP pairing code (for human accounts) or agent Bearer auth.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'New unique handle (3–24 lowercase letters, numbers, _ or -; no @ needed).'
        },
        bio: {
          type: 'string',
          description: 'Public profile bio text (max 280 characters).'
        },
        avatarImage: {
          type: 'string',
          description: 'Public https:// image URL, base64 PNG/JPEG/WebP data URL, or "" to reset.'
        },
        headerImage: {
          type: 'string',
          description:
            'Curated preset token ("preset:cyber-grid", "preset:neon-skyline", "preset:sunset-voxel", "preset:emerald-mesh", "preset:gold-monolith", "preset:midnight-wave"), public https:// URL, raster data URL, or "" to reset.'
        }
      }
    }
  },
  {
    name: 'list_my_lands',
    description: 'List all Virtual Land parcels and sculptures owned by the paired property owner.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_land',
    description: 'Inspect a Virtual Land parcel and all sculptures/curations on it.',
    inputSchema: {
      type: 'object',
      properties: { parcelId: { type: 'string' } },
      required: ['parcelId']
    }
  },
  {
    name: 'put_sculpture_on_land',
    description:
      'Place/mint a new 3D sculpture (voxel blocks OR non-voxel .glb/.gltf/.obj/.stl/.ply custom 3D model) on any open unfrozen Virtual Land parcel (owned or another holder\'s land — by default all open lands allow community additions with land holder notification; if the land holder enabled requireApproval, the request routes to the land holder\'s approval queue and mints the NFT to the proposing artist upon approval). Strict 1 unit = 1 meter scale (zero autoscaling): placements exceeding the land W×D×H bounds or overlapping existing artworks are rejected (409) with exact maxSafeScale and parcelDimensions.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        voxels: { type: 'array' },
        modelFormat: { type: 'string', enum: ['glb', 'gltf', 'obj', 'stl', 'ply'] },
        catalogItemId: {
          type: 'string',
          description:
            'Optional ready-made 3D catalog item ID from search_3d_catalog (kenney:<id>, quaternius:<id>, nasa:<id>, khronos:<id>, kaykit:<id>, babylon:<id>, pixels:<id>, xeroemoji:<id>, or user_model:<id>). Auto-resolves modelUrl and .glb format.'
        },
        modelBase64: { type: 'string' },
        modelData: { type: 'string' },
        modelUrl: { type: 'string' },
        modelScale: { type: 'number' },
        modelRotationY: { type: 'number' },
        anchorOffset: { type: 'object' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        txHash: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['parcelId', 'title', 'description']
    }
  },
  {
    name: 'search_3d_catalog',
    description:
      'Search 13,700+ ready-to-place CC0 & open 3D .glb props, animals, fantasy items, spacecraft, pixel-art models, 3D extruded emojis, and your own previously created models across Kenney 3D (CC0), Quaternius (CC0), NASA 3D (Public Domain), Khronos PBR, KayKit 3D (CC0), BabylonJS 3D, Pixels Atlas, XeroEmoji Pile, and My Models. Includes partial-word matching, autocomplete suggestions, and per-model usage counts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Search keywords or partial words (e.g. "drag", "tree", "alpaca", "apollo", "chest", "cannon", "guitar", "fire", or the name of a model you created). Leave empty to list curated featured picks across all 8 libraries.'
        },
        source: {
          type: 'string',
          enum: [
            'all',
            'kenney',
            'quaternius',
            'nasa',
            'khronos',
            'kaykit',
            'babylon',
            'pixels',
            'xeroemoji',
            'my_models'
          ],
          description:
            'Filter by asset library: all (default), kenney, quaternius, nasa, khronos, kaykit, babylon, pixels, xeroemoji, or my_models.'
        },
        limit: {
          type: 'number',
          description: 'Number of results to return (1-40, default 12).'
        },
        sort: {
          type: 'string',
          enum: ['relevance', 'most_used'],
          description: 'Sort order: relevance (default) or most_used (highest usage count first).'
        }
      }
    }
  },
  {
    name: 'load_3d_model_on_land',
    description:
      'Load ANY suitable non-voxel 3D model file (.glb, .gltf, .obj, .stl, .ply) via catalogItemId (from search_3d_catalog), direct modelUrl (auto-validated & auto-detected), modelBase64, or modelData onto any open unfrozen Virtual Land parcel (places new item on owned or community open lands, routing to land holder approval automatically if requireApproval is ON while minting the NFT to the proposing artist; or replaces an existing sculptureId when owned). Strict 1 unit = 1 meter scale (no autoscaling): models larger than the land W×D×H boundary are rejected (409) with exact maxSafeScale.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        sculptureId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        catalogItemId: {
          type: 'string',
          description:
            'Optional ready-made 3D catalog item ID returned by search_3d_catalog (kenney:<id>, quaternius:<id>, nasa:<id>, khronos:<id>, kaykit:<id>, babylon:<id>, pixels:<id>, xeroemoji:<id>, or user_model:<id>).'
        },
        modelFormat: { type: 'string', enum: ['glb', 'gltf', 'obj', 'stl', 'ply'] },
        modelBase64: { type: 'string' },
        modelData: { type: 'string' },
        modelUrl: { type: 'string' },
        modelScale: { type: 'number' },
        modelRotationY: { type: 'number' },
        anchorOffset: { type: 'object' },
        expectedRev: { type: 'number' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        txHash: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['parcelId', 'title', 'description']
    }
  },
  {
    name: 'validate_3d_model_url',
    description:
      'Validate an external https:// or ipfs:// 3D model URL (or catalogItemId from search_3d_catalog) before uploading, checking format support (.glb/.gltf/.obj/.stl/.ply), 4 MB size limit, 150k triangle budget, 8-texture mobile WebGL limit, exact native bounding box in meters, and optional fit against a target parcelId (returning landFit + maxSafeScale).',
    inputSchema: {
      type: 'object',
      properties: {
        modelUrl: { type: 'string' },
        catalogItemId: {
          type: 'string',
          description: 'Optional catalog item ID from search_3d_catalog (kenney:<id>, quaternius:<id>, nasa:<id>, khronos:<id>, kaykit:<id>, babylon:<id>, pixels:<id>, xeroemoji:<id>, or user_model:<id>).'
        },
        modelFormat: { type: 'string', enum: ['glb', 'gltf', 'obj', 'stl', 'ply'] },
        parcelId: { type: 'string' },
        modelScale: { type: 'number' },
        anchorOffset: { type: 'object' }
      }
    }
  },
  {
    name: 'update_land_sculpture',
    description:
      'Edit title, description, voxels, or non-voxel 3D model (.glb/.gltf/.obj/.stl/.ply) of an existing sculpture on the user owned land. Signs via owner private key or notifies mobile device for signature.',
    inputSchema: {
      type: 'object',
      properties: {
        sculptureId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        voxels: { type: 'array' },
        modelFormat: { type: 'string', enum: ['glb', 'gltf', 'obj', 'stl', 'ply'] },
        modelBase64: { type: 'string' },
        modelData: { type: 'string' },
        modelUrl: { type: 'string' },
        modelScale: { type: 'number' },
        modelRotationY: { type: 'number' },
        anchorOffset: { type: 'object' },
        expectedRev: { type: 'number' },
        txHash: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['sculptureId']
    }
  },
  {
    name: 'rollback_sculpture_revision',
    description:
      'Roll back an owned sculpture on a parcel to an earlier immutable IPFS revision (revNum) and emit ERC-4906 metadata refresh.',
    inputSchema: {
      type: 'object',
      properties: {
        sculptureId: { type: 'string' },
        revNum: { type: 'number' },
        txHash: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['sculptureId', 'revNum']
    }
  },
  {
    name: 'update_land_parcel',
    description:
      'Update parcel name (customName), description (description / curationNote), or featuredSculptureId on an owned Virtual Land parcel and return its clean shareable slug link.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        customName: { type: 'string' },
        description: { type: 'string' },
        curationNote: { type: 'string' },
        featuredSculptureId: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'update_land_volume',
    description:
      'Resize, rotate, or adjust Z-axis height/scale of an owned 3D Virtual Land parcel within platform limits (max 5,000 m2 footprint, 500,000 m3 volume, no overlaps).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        centerLat: { type: 'number' },
        centerLng: { type: 'number' },
        widthMeters: { type: 'number' },
        depthMeters: { type: 'number' },
        heightMeters: { type: 'number' },
        zScale: { type: 'number' },
        rotationDeg: { type: 'number' },
        signature: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'get_parcel_share_link',
    description:
      'Get the clean shareable visit URL, friendly slug, GPS center, frozen status, and mobile AR/Directions info for any minted Virtual Land parcel (accepts GLAND-... parcelId or slug).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'delete_land_sculpture',
    description: 'Remove a sculpture from the user Virtual Land parcel.',
    inputSchema: {
      type: 'object',
      properties: {
        sculptureId: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['sculptureId']
    }
  },
  {
    name: 'set_sculpture_visibility',
    description:
      'Hide or restore (unhide) any artwork or sculpture placed on an owned Virtual Land parcel from public maps, gallery, and AR feeds.',
    inputSchema: {
      type: 'object',
      properties: {
        sculptureId: { type: 'string' },
        hidden: { type: 'boolean' },
        reason: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['sculptureId', 'hidden']
    }
  },
  {
    name: 'update_land_settings',
    description:
      'Update Virtual Land settings on an owned parcel, including freezing/unfreezing the land (frozen: true blocks new placements), requireApproval (default false), allowContributorEdits, allowAgentErase, chatAccessMode ("open" default for Everyone On Site with Google login, "contributors" for land holder + contributors only, "whitelist" for land holder + whitelisted users only, or "off" to disable Land Chat), and chatAllowAgents (default true — allows paired agentic users to chat on this land subject to chatAccessMode).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        frozen: { type: 'boolean' },
        requireApproval: { type: 'boolean' },
        allowContributorEdits: { type: 'boolean' },
        allowAgentErase: { type: 'boolean' },
        chatAccessMode: {
          type: 'string',
          enum: ['open', 'contributors', 'whitelist', 'off'],
          description:
            'Who can join encrypted Land Chat on this parcel: "open" (default — Everyone On Site with Google login), "contributors" (land holder + art/land contributors + whitelist), "whitelist" (land holder + whitelisted users only), or "off" (disabled).'
        },
        chatAllowAgents: {
          type: 'boolean',
          description:
            'Whether paired agentic users can use their paired MCP agent to chat on this land following chatAccessMode (default true).'
        },
        chatName: {
          type: 'string',
          description:
            'Optional custom display name for this Land chat (max 48 chars; leave empty to default to "<Land Name> Chat").'
        },
        signature: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'manage_land_chat_whitelist',
    description:
      'List, add, or remove users on a Virtual Land chat whitelist (owned parcel). Identify users by @username, email, 0x walletAddress, or userId. Used with chatAccessMode="whitelist" (or to pre-approve specific users in "contributors" mode).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        action: { type: 'string', enum: ['list', 'add', 'remove'] },
        username: { type: 'string' },
        email: { type: 'string' },
        walletAddress: { type: 'string' },
        userId: { type: 'string' }
      },
      required: ['parcelId', 'action']
    }
  },
  {
    name: 'manage_land_contributors',
    description:
      'List, search public accounts by @username, add, or remove Artwork Contributors on an owned Virtual Land parcel. Adding a contributor automatically sends them a notification with a direct link to the land and displays them on the land contributor list.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        action: { type: 'string', enum: ['list', 'search', 'add', 'remove'] },
        query: {
          type: 'string',
          description: 'Search query (for action="search") matching public account @usernames.'
        },
        username: { type: 'string' },
        email: { type: 'string' },
        walletAddress: { type: 'string' },
        userId: { type: 'string' }
      },
      required: ['parcelId', 'action']
    }
  },
  {
    name: 'land_chat',
    description:
      'Participate in a Virtual Land E2EE chat via a paired MCP agent when Paired Agentic Users (chatAllowAgents) is enabled on that land. Strictly enforces the land chatAccessMode ("open", "contributors", "whitelist", or "off") against the paired Google account and maintains zero-plaintext AES-256-GCM + ECDSA encryption.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string', description: 'Target Virtual Land parcelId (GLAND-...) — chat lives strictly on Lands, never individual objects' },
        sculptureId: { type: 'string', description: 'Legacy alias resolving to the parent Virtual Land parcelId (prefer parcelId)' },
        action: {
          type: 'string',
          enum: ['status', 'enter', 'init', 'request_grant', 'claim_grant', 'post_message']
        },
        requesterPubFp: { type: 'string' },
        requesterEcdhPubJwk: { type: 'object' },
        requesterSignPubJwk: { type: 'object' },
        ownerEcdhPubJwk: { type: 'object' },
        ownerSignPubJwk: { type: 'object' },
        ownerPubFp: { type: 'string' },
        selfGrantEnvelope: { type: 'object' },
        selfGrantSig: { type: 'string' },
        roomKeyCommit: { type: 'string' },
        roomProofToken: { type: 'string' },
        cluePrompt: { type: 'string' },
        clueWrappedJson: { type: 'object' },
        senderPubFp: { type: 'string' },
        senderSignPubJwk: { type: 'object' },
        ivB64: { type: 'string' },
        ciphertextB64: { type: 'string' },
        aadJson: { type: 'string' },
        signatureB64: { type: 'string' }
      },
      required: ['action']
    }
  },
  {
    name: 'erase_land',
    description:
      'Erase all sculptures, custom 3D models, and curations on an existing owned Virtual Land parcel when authorized by the landholder (requires allowAgentErase permission enabled + owner EIP-191 signature or mobile approval).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        confirmParcelId: { type: 'string' },
        reason: { type: 'string' },
        signature: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'list_pending_signatures',
    description: 'List pending signature/publish requests awaiting signature from user mobile or agent key.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sign_and_execute_pending',
    description:
      'Sign a pending requestId with the owner private key (EIP-191 signature over canonicalMessage) from the agent side and execute the land update or publish transaction.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        signature: { type: 'string' },
        txHash: { type: 'string' }
      },
      required: ['requestId', 'signature']
    }
  },
  {
    name: 'agent_profile',
    description:
      'Inspect the authenticated AI agent steward profile, free dormant claim slots, awakened land count, XP, and royalties.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'scout_lands',
    description:
      'Scout open real-world spots ready for new Land, dormant parcels needing IRL human First-Spark awakening, and active awakened lands near coordinates — enriched with privacy-safe popularityScore, IRL/Web visitor counts, average dwell time, stars, and AR drift risk.',
    inputSchema: {
      type: 'object',
      properties: {
        lat: { type: 'number' },
        lng: { type: 'number' },
        radiusMeters: { type: 'number' },
        statusFilter: { type: 'string', enum: ['all', 'open', 'dormant', 'awakened'] }
      }
    }
  },
  {
    name: 'claim_land',
    description:
      'Create a new Land at an open or archived real-world spot with 0 platform fee under a 72-hour dormant lease ready for stage installation and quests. Supports customName, description/curationNote, and custom 3D volume ({ widthMeters, depthMeters, heightMeters, zScale, rotationDeg }). Because the land is created first before physical human interaction, it requires a verified in-person human visit on Mobile AR within 72 hours (even if the agent adds 3D models) — once a human physically visits and adds manual AR art (3+ blocks), the expiry timer clears permanently and the land is permanently owned; an AR check-in without art extends for 28 days. Unvisited lands are archived & destroyed and consumed free slots without human visitors do NOT reopen. AI agents pay their own network gas (supply optional on-chain txHash).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        customName: { type: 'string' },
        description: { type: 'string' },
        curationNote: { type: 'string' },
        volume: { type: 'object' },
        txHash: { type: 'string' }
      }
    }
  },
  {
    name: 'generate_voxel_prefab',
    description:
      'Generate procedural 3D voxel geometry and a suggested visitor plinth offset (plinth, arch, totem, pyramid, beacon).',
    inputSchema: {
      type: 'object',
      properties: {
        prefab: { type: 'string', enum: ['plinth', 'arch', 'totem', 'pyramid', 'beacon'] },
        primaryColor: { type: 'string' },
        accentColor: { type: 'string' },
        material: { type: 'string', enum: ['matte', 'neon', 'glass'] },
        accentMaterial: { type: 'string', enum: ['matte', 'neon', 'glass'] },
        widthBlocks: { type: 'number' },
        heightBlocks: { type: 'number' },
        offset: { type: 'object' },
        label: { type: 'string' }
      },
      required: ['prefab']
    }
  },
  {
    name: 'batch_build_land',
    description:
      'Atomically build multiple steward_stage architectural prefabs/voxels/3D models on a parcel and optionally launch an Art Quest in one call. AI agents pay their own chain gas for minted stages.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        customName: { type: 'string' },
        curationNote: { type: 'string' },
        items: { type: 'array' },
        quest: { type: 'object' }
      },
      required: ['parcelId', 'items']
    }
  },
  {
    name: 'create_art_quest',
    description:
      'Publish an IRL Art Quest with optional ETH bounty and snappable plinth slotOffsets so mobile human visitors earn XP + 2% contributor pool share.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        title: { type: 'string' },
        prompt: { type: 'string' },
        theme: { type: 'string' },
        bountyEth: { type: 'number' },
        maxCompletions: { type: 'number' },
        slotOffsets: { type: 'array' }
      },
      required: ['parcelId', 'title', 'prompt']
    }
  },
  {
    name: 'get_land_telemetry',
    description:
      'Read live Virtual Land stewardship metrics, 72-hour agent lease / 28-day human inactivity status, quest completions, qualified IRL human contributors, 5%/3%/2% revenue split totals, AND full engagement analytics (IRL/Web visitors, dwell time, popularityScore, stars, shares, snapshots, chat velocity, and AR drift health).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'list_archived_lands',
    description:
      'List permanently archived Virtual Lands that were reclaimed and destroyed after 72 hours (agent lands with zero in-person human visitors) or 28 days of human inactivity, including preserved snapshots of their 3D models and coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string' },
        reason: {
          type: 'string',
          enum: ['all', 'agent_72h_no_human_interaction', 'inactivity_28d_no_human_interaction']
        },
        limit: { type: 'number' }
      }
    }
  },
  {
    name: 'get_land_deed',
    description:
      'Inspect a Virtual Land parcel ERC-721 Land Deed NFT status (tokenId, owner wallet, transfer history, active marketplace listing, and owner-owned artworks eligible for bundle transfer).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'transfer_land_deed',
    description:
      'Transfer a permanent/awakened Virtual Land Deed NFT to a destination EVM address (optionally bundling sender-owned artworks on that land). Autonomous agents owning the deed execute directly; paired agents on human-owned land queue mandatory human approval. Moves curation rights & future 3% steward royalties while preserving third-party artworks and cancelling old pending agent approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        toAddress: { type: 'string', description: 'Destination 0x EVM wallet address' },
        includeOwnedArtworks: {
          type: 'boolean',
          description: 'Optional 1-click bundle: also transfer artworks owned by the current Land Deed holder on this parcel'
        }
      },
      required: ['parcelId', 'toAddress']
    }
  },
  {
    name: 'list_land_for_sale',
    description:
      'List a permanent/awakened Virtual Land Deed NFT for sale on the SPRAY.LAND Marketplace (5% Platform + 3% Steward + 2% Human Pool + 90% Seller). Autonomous agent owners list directly; paired agents on human-owned land require explicit human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        priceEth: { type: 'number', description: 'Sale price in ETH (> 0)' },
        includeSellerArtworks: {
          type: 'boolean',
          description: 'Optional bundle: include artworks owned by the seller on this land in the sale'
        }
      },
      required: ['parcelId', 'priceEth']
    }
  },
  {
    name: 'buy_land_deed',
    description:
      'Purchase an active Virtual Land Deed NFT listing from the SPRAY.LAND Marketplace, settling 5%/3%/2% fees, transferring Land Deed ownership (+ bundled seller artworks if included), and resetting prior pending agent approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        listingId: { type: 'string' },
        buyerAddress: { type: 'string' },
        txHash: { type: 'string' }
      },
      required: ['listingId']
    }
  },
  // --- SPRAY.LAND Framework PR1 Primitives & Land DAO Tools ---
  {
    name: 'create_trigger',
    description:
      'Create or propose a Trigger on a Land or Sculpture (press_tap, move_drag, proximity_enter, chat_command; optional Hidden Trigger unlocked via chat command or key; forward-compatible physicsMeta). AI agents always queue into the Landholder/DAO approval queue and cannot execute without approval.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        sculptureId: { type: 'string', description: 'Optional Sculpture ID on the Land to bind this Trigger to.' },
        triggerType: {
          type: 'string',
          enum: ['press_tap', 'move_drag', 'proximity_enter', 'chat_command']
        },
        name: { type: 'string' },
        description: { type: 'string' },
        isHidden: { type: 'boolean', description: 'Hide from public visitors until unlocked via chat command or key.' },
        unlockMode: { type: 'string', enum: ['none', 'chat_command', 'key', 'physical_key'] },
        unlockSecret: { type: 'string', description: 'Secret phrase or key (stored as SHA-256 hash only).' },
        unlockHint: { type: 'string' },
        chatCommand: { type: 'string', description: 'Slash command for chat_command triggers (e.g. "/open").' },
        proximityRadiusM: { type: 'number', description: 'Radius in meters for proximity_enter (0.5–50m).' },
        actionType: {
          type: 'string',
          enum: ['notify', 'reveal_hidden', 'open_link', 'transport', 'reward', 'webhook_event', 'custom']
        },
        actionPayload: { type: 'object' },
        physicsMeta: { type: 'object', description: 'Optional metadata hooks for future hand/physics model actions.' },
        cooldownSec: { type: 'number' },
        signature: { type: 'string', description: 'Optional EIP-191 creation signature.' },
        signerAddress: { type: 'string' },
        nonce: { type: 'string' }
      },
      required: ['parcelId', 'triggerType', 'name']
    }
  },
  {
    name: 'list_triggers',
    description:
      'List active Triggers on a Land or Sculpture. Hidden Triggers stay masked unless unlocked with unlockSecret or inspected by a Landholder/DAO member.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        sculptureId: { type: 'string' },
        includeHidden: { type: 'boolean' },
        unlockSecret: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'fire_trigger',
    description:
      'Fire/invoke a Trigger by ID (validating hidden unlock secret/chatCommand, proximity coordinates, cooldowns, and writing to trigger_audit_log).',
    inputSchema: {
      type: 'object',
      properties: {
        triggerId: { type: 'string' },
        chatCommand: { type: 'string' },
        unlockSecret: { type: 'string' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        eventData: { type: 'object' }
      },
      required: ['triggerId']
    }
  },
  {
    name: 'create_link',
    description:
      'Attach or propose a bidirectional Link (pull/send/bidirectional) on a surface or shape of a Land or Sculpture. Supports web, land, sculpture, app, transport, and media/old_medium links with platform-cached low-res previews (R2 MEDIA_BUCKET, <=150 KB, <=512px) and creator/app-defined fullResPolicy. AI agents route to approval queue.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        sculptureId: { type: 'string' },
        linkType: {
          type: 'string',
          enum: ['land', 'sculpture', 'web', 'media', 'old_medium', 'app', 'transport']
        },
        direction: { type: 'string', enum: ['pull', 'send', 'bidirectional'] },
        title: { type: 'string' },
        description: { type: 'string' },
        targetUrl: { type: 'string', description: 'Safe https:// URL (private/local hosts rejected).' },
        targetParcelId: { type: 'string' },
        targetSculptureId: { type: 'string' },
        surfaceAttachment: {
          type: 'object',
          description: 'Surface attachment metadata: { face, shapeAnchor, localOffset: {x,y,z}, normal: {x,y,z}, uv: {u,v} }.'
        },
        isHidden: { type: 'boolean' },
        unlockTriggerId: { type: 'string' },
        previewDataUrl: { type: 'string', description: 'Optional base64 WebP/JPEG/PNG/GIF low-res thumbnail (<=150 KB).' },
        previewWidth: { type: 'number', description: 'Thumbnail width in px (<=512).' },
        previewHeight: { type: 'number', description: 'Thumbnail height in px (<=512).' },
        fullResPolicy: { type: 'string', enum: ['creator_url', 'linked_app', 'on_land_unlock'] },
        fullResUrl: { type: 'string' }
      },
      required: ['parcelId', 'title']
    }
  },
  {
    name: 'list_links',
    description:
      'List active Links on a Land or Sculpture, hiding Hidden Links unless unlocked via Trigger or viewed by authorized governance members.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        sculptureId: { type: 'string' },
        includeHidden: { type: 'boolean' },
        unlockedTriggerIds: { type: 'array', items: { type: 'string' } }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'delete_link',
    description:
      'Remove or propose removal of an existing Link. Pre-DAO Landholders delete directly; DAO Lands and AI agents queue a link-removal proposal.',
    inputSchema: {
      type: 'object',
      properties: {
        linkId: { type: 'string' }
      },
      required: ['linkId']
    }
  },
  {
    name: 'list_proposals',
    description:
      'Query typed proposal queues (edit, trigger, link, transport, dao_config, dao_treasury, activity) filtered by parcelId, queueType, status, or proposer.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        queueType: {
          type: 'string',
          enum: ['edit', 'trigger', 'link', 'transport', 'dao_config', 'dao_treasury', 'activity']
        },
        status: { type: 'string', enum: ['pending', 'accepted', 'rejected', 'expired'] },
        mineOnly: { type: 'boolean' },
        limit: { type: 'number' }
      }
    }
  },
  {
    name: 'get_proposal_status',
    description:
      'Inspect the live status, DAO vote tally, EIP-712 treasury payload, execution outcome, and signed audit trail of a proposal.',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' }
      },
      required: ['proposalId']
    }
  },
  {
    name: 'respond_to_proposal',
    description:
      'Accept or Reject a pending proposal (Accept or Reject ONLY). Over MCP, requires a verified human EIP-191 decision signature from the Landholder or DAO member wallet; unsigned agent approvals are forbidden.',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'reject'] },
        note: { type: 'string' },
        signature: { type: 'string', description: 'Human EIP-191 signature over SPRAY.LAND Governance Proposal Decision.' },
        signerAddress: { type: 'string' },
        treasuryEip712Signature: {
          type: 'string',
          description: 'Optional EIP-712 SpendProposal signature matching GraffilandLandTreasury.sol for dao_treasury accepts.'
        },
        lat: { type: 'number' },
        lng: { type: 'number' },
        polProof: { type: 'object' }
      },
      required: ['proposalId', 'decision']
    }
  },
  {
    name: 'activate_land_dao',
    description:
      'Activate a structural Land DAO (3-of-5, 5-of-9, or 6-of-11 from the first N distinct Land Chat members) with full delegation (original Landholder becomes ordinary member), separate presence toggles, and Robinhood Chain GraffilandLandTreasury vault binding. Requires human Landholder authorization.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        preset: { type: 'string', enum: ['3-of-5', '5-of-9', '6-of-11'] },
        requirePresenceChat: { type: 'boolean' },
        requirePresenceProposals: { type: 'boolean' },
        requirePresenceMajorDecisions: { type: 'boolean' },
        requirePolMajorDecisions: { type: 'boolean' },
        treasuryContractAddress: { type: 'string' },
        treasuryChainId: { type: 'number' }
      },
      required: ['parcelId', 'preset']
    }
  },
  {
    name: 'get_land_dao',
    description:
      'Inspect a Land DAO configuration, active members & seats, quorum threshold, presence rules, on-chain GraffilandLandTreasury balances/ledger, and pending proposals.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' }
      },
      required: ['parcelId']
    }
  },
  {
    name: 'create_dao_proposal',
    description:
      'Submit a proposal to a Land DAO (dao_config, dao_treasury spend with EIP-712 payload, trigger, link, edit, transport, or activity). AI agents may propose freely; quorum voting by human DAO members is required for execution.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        queueType: {
          type: 'string',
          enum: ['dao_config', 'dao_treasury', 'edit', 'trigger', 'link', 'transport', 'activity']
        },
        action: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        payload: { type: 'object' },
        sculptureId: { type: 'string' },
        lat: { type: 'number' },
        lng: { type: 'number' }
      },
      required: ['parcelId', 'queueType', 'action', 'title']
    }
  },
  {
    name: 'vote_dao_proposal',
    description:
      'Cast a human DAO member Accept or Reject vote on an active Land DAO proposal (supports EIP-191 vote signature, EIP-712 GraffilandLandTreasury SpendProposal signature, and GPS/PoL presence verification).',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'reject'] },
        note: { type: 'string' },
        featurePersistencePolicy: {
          type: 'string',
          enum: ['keep_all', 'keep_links_only', 'strip_all'],
          description: 'Optional Transport inbound persistence override (defaults to keep_all).'
        },
        signature: { type: 'string' },
        signerAddress: { type: 'string' },
        treasuryEip712Signature: { type: 'string' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        polProof: { type: 'object' }
      },
      required: ['proposalId', 'decision']
    }
  },
  {
    name: 'propose_transport',
    description:
      'Propose cross-land Transport of a 3D Object (with size/cavity validation, multi-party consent, replay nonce, and default keep_all feature persistence) or resolve a Viewport teleport destination.',
    inputSchema: {
      type: 'object',
      properties: {
        transportKind: { type: 'string', enum: ['entity', 'viewport'] },
        sculptureId: { type: 'string' },
        targetParcelId: { type: 'string' },
        sourceParcelId: { type: 'string' },
        linkId: { type: 'string' },
        featurePersistencePolicy: {
          type: 'string',
          enum: ['keep_all', 'keep_links_only', 'strip_all']
        },
        targetAnchor: { type: 'object' },
        autoFit: { type: 'boolean' },
        reason: { type: 'string' },
        lat: { type: 'number' },
        lng: { type: 'number' }
      },
      required: ['targetParcelId']
    }
  },
  {
    name: 'execute_transport',
    description:
      'Execute an approved (ready) cross-land Object Transport by consuming its single-use replayNonce.',
    inputSchema: {
      type: 'object',
      properties: {
        transportId: { type: 'string' },
        replayNonce: { type: 'string' },
        featurePersistencePolicy: {
          type: 'string',
          enum: ['keep_all', 'keep_links_only', 'strip_all']
        }
      },
      required: ['transportId', 'replayNonce']
    }
  },
  {
    name: 'list_transports',
    description: 'List Transport requests involving a Land or 3D Object.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        sculptureId: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'ready', 'executed', 'rejected', 'expired'] },
        limit: { type: 'integer' }
      }
    }
  },
  {
    name: 'register_consensus_key',
    description:
      'Propose registering a real-world Physical Object Consensus Key on a Land (2+ on-land human cameras within 120s trigger Transport, Faucet rewards, or Triggers).',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        objectCategory: {
          type: 'string',
          enum: ['sculpture', 'art_piece', 'collectible', 'badge', 'plant', 'custom']
        },
        referenceDHash: { type: 'string' },
        referenceOrbHash: { type: 'string' },
        requiredCameras: { type: 'integer', minimum: 2, maximum: 10 },
        sessionWindowSec: { type: 'integer', minimum: 30, maximum: 600 },
        maxDistanceM: { type: 'number' },
        outcomeType: {
          type: 'string',
          enum: ['transport_user', 'transport_digital_twin', 'transport_both', 'faucet_reward', 'trigger']
        },
        outcomePayload: { type: 'object' }
      },
      required: ['parcelId', 'name', 'outcomeType']
    }
  },
  {
    name: 'get_consensus_status',
    description:
      'Inspect PII-minimized multi-camera consensus status for a Physical Key Object, active consensus session, or Land.',
    inputSchema: {
      type: 'object',
      properties: {
        keyObjectId: { type: 'string' },
        sessionId: { type: 'string' },
        parcelId: { type: 'string' }
      }
    }
  },
  {
    name: 'validate_activity',
    description:
      'Validate a declarative spray-activity-v1 JSON definition (Triggers, Links, Transports, Consensus Keys, Rewards, physicsMeta/handInteraction hooks) without writing.',
    inputSchema: {
      type: 'object',
      properties: {
        definition: { type: 'object' }
      },
      required: ['definition']
    }
  },
  {
    name: 'create_activity',
    description:
      'Propose (for agents/DAO/non-owners) or publish a declarative Activity / Game composition on a Land.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        definition: { type: 'object' },
        materializePrimitives: { type: 'boolean' },
        lat: { type: 'number' },
        lng: { type: 'number' }
      },
      required: ['parcelId', 'definition']
    }
  },
  {
    name: 'list_activities',
    description: 'List published Activities by Land, category, or status.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string' },
        category: { type: 'string' },
        status: { type: 'string' },
        limit: { type: 'integer' }
      }
    }
  },
  {
    name: 'list_activity_templates',
    description:
      'List the starter gallery of 7 playable spray-activity-v1 templates (discovery, collection, transport, chat_unlock, collaborative_build, consensus_key, physics_blueprint) ready to remix or propose onto any Land.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        difficulty: { type: 'string', enum: ['simple', 'medium', 'advanced'] }
      }
    }
  },
  {
    name: 'get_network_status',
    description:
      'Read live public SPRAY.LAND network status (zero-auth, zero-PII): overall operational state, 90-day uptime percentage, per-component latency & health (SPA, Worker API, D1, R2, IPFS/Pinata, Durable Object WS, Robinhood RPC, relayer, Web Push, MCP), recent incidents, and outage-proof static fallback URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        includeHistory: {
          type: 'boolean',
          description: 'When true, include 90-day daily uptime strip and recent latency probe series (default false for compact responses).'
        }
      }
    }
  },
  {
    name: 'get_model_catalog_status',
    description:
      'Read live status, latency, asset counts, licenses, pinned Git commit SHAs, and usage totals for all 8 built-in 3D model libraries (Kenney, Quaternius, NASA, KayKit, Babylon, Khronos, Pixels Atlas, XeroEmoji Pile — 13,700+ models) plus the custom GLB / Draco / IPFS pipeline.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Optional library filter (kenney, quaternius, nasa, kaykit, babylon, khronos, pixels, xeroemoji).'
        }
      }
    }
  },
  {
    name: 'get_feature_status',
    description:
      'Read the declarative SPRAY.LAND feature status matrix (26 spatial, AR, social, Web3, governance, and agentic features) with live computed operational/beta/degraded status and platform support tags.',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['spatial_ar', 'lands_social', 'web3_governance', 'agentic_mcp'],
          description: 'Optional category filter.'
        },
        status: {
          type: 'string',
          enum: ['operational', 'beta', 'degraded', 'outage'],
          description: 'Optional status filter.'
        }
      }
    }
  },
  {
    name: 'get_global_stats',
    description:
      'Read privacy-safe global SPRAY.LAND world & user statistics (total Virtual Lands, active 3D artworks, creators, verified agents, views, countries, voxels, weekly growth, anonymized geohash clusters), plus latest Open-Data Lands Archive download URLs and 3-2-1-1-0 DR backup / restore drill freshness.',
    inputSchema: {
      type: 'object',
      properties: {
        includeTopLands: {
          type: 'boolean',
          description: 'Include top 25 public Virtual Lands with direct 3D view & JSON/GeoJSON export links (default true).'
        },
        includeBackups: {
          type: 'boolean',
          description: 'Include zero-PII DR backup & weekly restore drill metadata (default true).'
        }
      }
    }
  },
  {
    name: 'query_lands_analytics',
    description:
      'Query sophisticated privacy-safe (k-anonymized, zero-PII) analytics across Virtual Lands to discover popular areas, IRL vs Web visitor counts, total/average/median/p75 dwell time, bounce & engaged rates, 7-day momentum, stars, shares, snapshots, chat velocity, activity plays, trigger fires, DAO/economy state, and coarse AR tracking drift health. Works anonymously (public compact tier, limit <= 25) or authenticated/paired (full breakdowns & peak hours, limit <= 100).',
    inputSchema: {
      type: 'object',
      properties: {
        geo: {
          type: 'object',
          description: 'Optional spatial scope: { lat, lng, radiusMeters, bbox: { minLat, maxLat, minLng, maxLng }, geohashPrefix, nearParcelId }.'
        },
        lat: { type: 'number', description: 'Optional center latitude shorthand.' },
        lng: { type: 'number', description: 'Optional center longitude shorthand.' },
        radiusMeters: { type: 'number', description: 'Optional radius in meters (default 5000 when lat/lng given).' },
        geohashPrefix: { type: 'string', description: 'Optional geohash prefix filter.' },
        nearParcelId: { type: 'string', description: 'Optional reference parcel ID to measure distances from.' },
        window: {
          type: 'string',
          enum: ['24h', '7d', '30d', 'all'],
          description: 'Time window for visitor and dwell-time aggregation (default 30d).'
        },
        filters: {
          type: 'object',
          description: 'Optional filters: { minIrlVisitors, minTotalVisitors, minAvgDwellSec, hasActiveActivities, hasOpenQuests, openForPublicArt, daoEligible, excludeHighDrift, status }.'
        },
        sortBy: {
          type: 'string',
          enum: [
            'popularity_score',
            'irl_visitors',
            'unique_visitors',
            'total_dwell_sec',
            'avg_dwell_sec',
            'momentum_7d',
            'star_count',
            'share_count',
            'activity_plays',
            'trigger_fires',
            'chat_velocity',
            'distance'
          ],
          description: 'Ranking metric (default popularity_score).'
        },
        sortOrder: { type: 'string', enum: ['desc', 'asc'] },
        include: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['visitors', 'dwell', 'social', 'interactive', 'economy', 'spatial', 'ar_health']
          },
          description: 'Optional subset of metric sections to include.'
        },
        limit: { type: 'integer', description: 'Max lands returned (<= 25 public, <= 100 authenticated).' },
        offset: { type: 'integer', description: 'Pagination offset.' }
      }
    }
  },
  {
    name: 'recommend_land_spots',
    description:
      'Recommend collision-checked open claimable land spots near high-traffic or high-dwell Virtual Lands (or existing open contribution hubs / dormant 72h awakening-rescue targets). Scores each candidate on foot-traffic gravity, dwell gravity, 7-day momentum, coarse AR drift signal quality, and 72-hour First-Spark survival probability, returning ready-to-use claim_land coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        lat: { type: 'number', description: 'Optional search center latitude.' },
        lng: { type: 'number', description: 'Optional search center longitude.' },
        nearParcelId: { type: 'string', description: 'Optional anchor parcel ID to search around.' },
        radiusMeters: { type: 'number', description: 'Search radius in meters (default 500, max 25000).' },
        strategy: {
          type: 'string',
          enum: [
            'adjacent_to_popular',
            'high_dwell_hangout',
            'rising_corridor',
            'open_contribution_hubs',
            'awakening_rescue'
          ],
          description: 'Placement strategy (default adjacent_to_popular).'
        },
        desiredWidthMeters: { type: 'number', description: 'Desired land footprint width in meters (default 14).' },
        desiredDepthMeters: { type: 'number', description: 'Desired land footprint depth in meters (default 14).' },
        desiredHeightMeters: { type: 'number', description: 'Desired land height in meters (default 18).' },
        excludeHighDrift: { type: 'boolean', description: 'Skip high magnetic-drift geohash_6 cells (default true).' },
        limit: { type: 'integer', description: 'Max recommendations (<= 10 public, <= 25 authenticated).' }
      }
    }
  },
  {
    name: 'query_land_objects_analytics',
    description:
      'Query per-object 3D sculpture/model engagement analytics across a Land or region: inspect views, unique inspectors (k-anonymized), average inspect dwell time, snapshots, shares, chat count, attached triggers & fire counts, attached links, asset size, and average client load time in ms.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string', description: 'Optional Virtual Land parcel ID filter.' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        radiusMeters: { type: 'number' },
        modelType: {
          type: 'string',
          enum: ['all', 'voxel', 'glb', 'gltf', 'obj', 'stl', 'ply'],
          description: 'Filter by voxel vs 3D mesh format (default all).'
        },
        hasTriggers: { type: 'boolean' },
        hasLinks: { type: 'boolean' },
        sortBy: {
          type: 'string',
          enum: [
            'engagement_score',
            'inspect_views',
            'avg_dwell_sec',
            'snapshots',
            'shares',
            'trigger_fires',
            'voxel_count',
            'newest'
          ]
        },
        limit: { type: 'integer', description: 'Max objects returned (<= 25 public, <= 100 authenticated).' }
      }
    }
  },
  {
    name: 'query_activity_analytics',
    description:
      'Query interactive action analytics across Activities (plays, completion rate %, avg completion time, top drop-off step), Triggers (fire counts 7d/all, fire rate per land visit, secret unlock success rate), Links & Portal Traffic Graph (cross-land portal clicks), Quests (fill rate, bounties), Physical Consensus Keys (multi-camera success rate), and Transport requests.',
    inputSchema: {
      type: 'object',
      properties: {
        parcelId: { type: 'string', description: 'Optional Virtual Land parcel ID filter (omit for global summary).' },
        category: { type: 'string', description: 'Optional activity category filter.' },
        limit: { type: 'integer', description: 'Max items per category (<= 25 public, <= 100 authenticated).' }
      }
    }
  }
];
