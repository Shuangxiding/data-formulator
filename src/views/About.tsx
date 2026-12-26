// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { Box, Typography, Button, useTheme, alpha } from "@mui/material";
import { borderColor, radius } from '../app/tokens';
import { textVar } from '../app/layout';
import React, { FC } from "react";

import { toolName } from "../app/App";
import { useSelector } from "react-redux";
import { DataFormulatorState } from "../app/dfSlice";
import { useTranslation } from 'react-i18next';


interface Feature {
    title: string;
    description: string;
    media: string;
    mediaType: 'image' | 'video';
}

export const About: FC<{}> = function About({ }) {
    const theme = useTheme();
    const { t } = useTranslation();

    const features: Feature[] = [
        {
            title: t('about.feature1Title'),
            description: t('about.feature1Description'),
            media: "/yunji-feature-1.svg",
            mediaType: "image"
        },
        {
            title: t('about.feature2Title'),
            description: t('about.feature2Description'),
            media: "/yunji-feature-2.svg",
            mediaType: "image"
        },
        {
            title: t('about.feature3Title'),
            description: t('about.feature3Description'),
            media: "/yunji-feature-3.svg",
            mediaType: "image"
        },
        {
            title: t('about.feature4Title'),
            description: t('about.feature4Description'),
            media: "/yunji-feature-4.svg",
            mediaType: "image"
        }
    ];

    let actionButtons = (
        <Box component="nav" aria-label="Primary actions" sx={{ display: 'flex', justifyContent: 'center', gap: 1.5, mb: 4, flexWrap: 'wrap' }}>
            <Button size="large" variant="contained" color="primary"
                sx={{ textTransform: 'none', px: 4 }}
                href="/app"
            >{t('about.startExploration')}</Button>
        </Box>
    );

    return (
        <Box 
            component="main"
            role="main"
            sx={{
                display: "flex", 
                flexDirection: "column", 
                overflowY: "auto",
                width: '100%',
                height: '100%',
                background: `
                    linear-gradient(90deg, ${alpha(theme.palette.text.secondary, 0.01)} 1px, transparent 1px),
                    linear-gradient(0deg, ${alpha(theme.palette.text.secondary, 0.01)} 1px, transparent 1px)
                `,
                backgroundSize: '16px 16px',
            }}
        >
            <Box sx={{margin:'auto', py: 4, display: "flex", flexDirection: "column", textAlign: "center", maxWidth: 1000, width: '100%', px: 3}}>
                {/* Header with title */}
                <Box component="header" sx={{display: 'flex', flexDirection: 'column', alignItems: 'center', mx: 'auto', mt: 2}}>
                    <Box component="img" src="/data-formulator-logo-128.png" alt="云集" sx={{ width: 88, height: 88, objectFit: 'contain', mb: 1 }} />
                    <Typography component="h1" fontSize={56} sx={{letterSpacing: '0.08em', fontWeight: 600}}>{toolName}</Typography>
                    <Typography component="p" sx={{ 
                        fontSize: 24, color: theme.palette.text.secondary, 
                        textAlign: 'center', mb: 4}}>
                        {t('landing.tagline')}
                    </Typography>
                </Box>
                
                {actionButtons}

                {/* Features Grid - 2 columns, 4 rows */}
                <Box 
                    component="section" 
                    aria-label={t('about.featuresAria')}
                    sx={{ display: 'flex', flexDirection: 'column', gap: 5, mt: 2 }}
                >
                    {features.map((feature, index) => (
                        <Box 
                            component="article"
                            key={index}
                            aria-labelledby={`feature-title-${index}`}
                            sx={{ 
                                display: 'flex', 
                                flexDirection: index % 2 === 0 ? 'row' : 'row-reverse',
                                gap: 4,
                                alignItems: 'center',
                            }}
                        >
                            {/* Text Content */}
                            <Box sx={{ 
                                flex: 1,
                                textAlign: index % 2 === 0 ? 'left' : 'right',
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'center',
                            }}>
                                <Typography 
                                    component="h2"
                                    id={`feature-title-${index}`}
                                    sx={{ 
                                        fontSize: 28,
                                        fontWeight: 500,
                                        mb: 1.5,
                                        color: theme.palette.text.primary,
                                    }}
                                >
                                    {feature.title}
                                </Typography>
                                <Typography 
                                    component="p"
                                    sx={{ 
                                        fontSize: textVar.xxl,
                                        color: 'text.secondary', 
                                        lineHeight: 1.7,
                                    }}
                                >
                                    {feature.description}
                                </Typography>
                            </Box>

                            {/* Media Content */}
                            <Box sx={{ 
                                flex: 1,
                                borderRadius: radius.md,
                                overflow: 'hidden',
                                border: `1px solid ${borderColor.divider}`,
                            }}>
                                {feature.mediaType === 'video' ? (
                                    <Box
                                        component="video"
                                        src={feature.media}
                                        autoPlay
                                        loop
                                        muted
                                        playsInline
                                        preload="metadata"
                                        aria-label={t('about.videoDemoAria', { title: feature.title })}
                                        sx={{
                                            width: '100%',
                                            height: 'auto',
                                            display: 'block',
                                        }}
                                    />
                                ) : (
                                    <Box
                                        component="img"
                                        src={feature.media}
                                        alt={feature.title}
                                        loading="lazy"
                                        sx={{
                                            width: '100%',
                                            height: 'auto',
                                            display: 'block',
                                        }}
                                    />
                                )}
                            </Box>
                        </Box>
                    ))}
                </Box>

                <Box sx={{ mt: 6, mx: 2 }}>
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                        <strong>{t('about.dataHandling')}</strong> {t('about.dataHandlingText')}
                    </Typography>
                    <Typography variant="body2" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>
                        {t('about.researchPrototype')}
                    </Typography>
                </Box>
            </Box>

            {/* Footer */}
            <Box 
                component="footer"
                role="contentinfo"
                sx={{ color: 'text.secondary', display: 'flex', 
                    backgroundColor: 'rgba(255, 255, 255, 0.89)',
                    alignItems: 'center', justifyContent: 'center' }}
            >
                <Typography component="span" sx={{ fontSize: textVar.sm }}>
                    © {new Date().getFullYear()} 喜珊互联 · 云集
                </Typography>
            </Box>
        </Box>)
}
