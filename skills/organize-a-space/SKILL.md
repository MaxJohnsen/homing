---
name: organize-a-space
description: How to organize a space's pages into a few collections, so the user and any assistant find their way in it. Use it when the user asks you to organize or tidy a space's pages, or says yes when you offer to.
---

# Organizing a space

A space's pages come as one list, the most recently changed first. Past a dozen or so, that list is hard to find one's way in. A few collections, each gathering the pages about one kind of thing, make the space read like a well-kept folder, for the user and for every assistant after you. Organizing only puts pages in collections: it changes no text.

## Steps

1. **Get the map.** Call `context` for the space. Its list of pages gives each page's type, the collections it's in and how many pages a collection gathers. Read a page only where its title and type don't say what it's about.
2. **Look beside it.** `context` without a space lists the user's spaces. Where this one sits beside others of its kind under the same parent, such as the other clients or the other projects, call `context` for one or two of them. Where they have collections for the same kind of thing, reuse their names, so spaces of one kind are organized alike.
3. **Choose a few collections**, usually three to six, each named for what someone would look for, in the language the space is written in. Keep a collection the space already has where it fits. No collection for fewer than three pages. Collections are not a hierarchy, and a page can be in several.
4. **Make them.** A collection is a page. Create each with `remember`: its title as `page`, `type` collection, and one sentence saying what it gathers as `text`.
5. **Put the pages in**, each with `remember`: the page as `page` and the collection's reference as `gatherInto`.
6. **Tell the user** the collections and what is in each, and what you left outside and why.

## What stays outside

Pages that serve the whole space, such as Open and Course of things, stay outside every collection. So does a page that fits none: leave it outside rather than make a collection for it.

## Always

- Organizing changes no text. Don't rewrite, merge, move or archive pages as part of it. Where two pages look like the same subject, or one looks finished, tell the user and let them decide.
- It all goes on the user's private side: others in the space don't see these collections. When the space has other members, say so to the user.

## Afterwards

A new page goes in its collection as it is made: give `remember` the collection as `gatherInto` when you create the page.
