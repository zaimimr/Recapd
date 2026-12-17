import { useEffect } from "react";
import { notFound } from "../seo";
import "../styles/Page.css";

export default function NotFound() {
	useEffect(() => {
		document.title = notFound.title;
	}, []);

	return (
		<div className="page-container">
			<h1>{notFound.heading}</h1>
			<p>{notFound.copy}</p>
			<ul>
				{notFound.links.map((link) => (
					<li key={link.path}>
						<a href={link.path}>{link.name}</a>
					</li>
				))}
			</ul>
		</div>
	);
}
